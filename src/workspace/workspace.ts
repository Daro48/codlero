import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { windowStorage } from "../window-storage.ts";
import { ProjectState } from "../editor-state.ts";
import { button, make } from "../view.ts";
import { coalesce } from "../files-tree.ts";
import type { Change } from "../explorer-model.ts";
import { bridge, rootFor, type Root, type Location } from "./bridge.ts";
import { restore } from "./state.ts";

const key = "codlero.workspace";
export function workspace(context:{projectPath:()=>string}, head:HTMLElement,
  refresh:()=>void, changed:(change:Change)=>void, report:(text:string)=>void) {
  const hostPath = context.projectPath.bind(context);
  let host = hostPath();
  const controller = new AbortController();
  const {signal} = controller;
  const roots = new Map<string,Root>();
  let active:Root|undefined;
  let raw = null;
  try { raw = windowStorage.getItem(key); } catch { /* private window */ }
  const state = restore(raw);
  const known = new Map(state.roots.map(path => [rootFor(path).id,path]));
  const bar = make("div","files-head files-roots");
  const select = make("select");
  select.setAttribute("aria-label","Aktiver Projektordner");
  const remove = button("−","quiet",()=>{
    if (!active || active.path === host) return;
    const next = [...roots.values()].find(r=>r !== active);
    if (!next) return;
    roots.delete(active.id);
    known.delete(active.id);
    activate(next);
  });
  remove.title = "Ordner aus Workspace entfernen";
  const add = button("+","quiet",()=>void choose());
  add.title = "Projektordner hinzufügen";
  bar.append(select,add,remove);
  head.after(bar);
  const api = bridge(roots,()=>active?.id ?? null,activate,signal);
  let generation = 0;
  let ready = false;
  function persist() {
    state.host = host;
    state.roots = [...known.values()];
    if (ready) state.active = active?.id ?? "";
    try { windowStorage.setItem(key,JSON.stringify(state)); } catch { report("Workspace konnte nicht gespeichert werden."); }
  }
  function render() {
    select.replaceChildren(...Array.from(roots.values(),r=>{
      const option = new Option(r.name,r.id);
      option.title = r.path;
      if ([...roots.values()].some(other=>other !== r && other.name === r.name)) option.textContent = r.path;
      return option;
    }));
    select.value = active?.id ?? "";
    select.title = active?.path ?? "";
    remove.disabled = !active || active.path === host || roots.size < 2;
    persist();
    api.publish();
    void sync();
  }
  function register(path:string) {
    const root = rootFor(path);
    known.set(root.id,path);
    roots.set(root.id,root);
    return root;
  }
  function activate(root:Root, location?:Location) {
    if (signal.aborted || roots.get(root.id) !== root) return;
    generation++;
    const switched = active !== root;
    if (!switched && !location) { render(); return; }
    active = root;
    if (switched) {
      refresh();
      window.dispatchEvent(new CustomEvent("codlero:editor-refresh"));
    }
    let path = location?.path;
    if (!path && switched) {
      try {
        const session = ProjectState.restore(windowStorage.getItem("codlero.editor.v1/" + root.path));
        path = session.selected[session.active];
      } catch { /* ohne gespeicherten Tab */ }
    }
    if (path) window.dispatchEvent(new CustomEvent("codlero:open-file", {
      detail:{projectPath:root.path,path,line:location?.line,column:location?.column}
    }));
  }
  select.onchange = ()=>{ const root = roots.get(select.value); if (root) activate(root); };
  async function inspect(path:string) {
    const project = await invoke<{path:string}>("inspect_project",{path});
    if (signal.aborted) return;
    return roots.get(rootFor(project.path).id) ?? register(project.path);
  }
  async function choose() {
    try {
      const path = await open({directory:true,title:"Projektordner hinzufügen"});
      if (!path || signal.aborted) return;
      const root = await inspect(path);
      if (root) activate(root);
    } catch (error) { report(String(error)); }
  }
  const watched = new Set<string>();
  const stale = new Set<string>();
  let off:(()=>void)|undefined;
  let retry = 0;
  const sync = coalesce(async()=>{
    clearTimeout(retry);
    const wanted = new Set(signal.aborted ? [] : Array.from(roots.values(),r=>r.path));
    let failed = false;
    for (const projectPath of watched) if (!wanted.has(projectPath) || stale.has(projectPath)) {
      try { await invoke("unwatch_project",{projectPath}); watched.delete(projectPath); }
      catch { failed = true; }
    }
    try {
      if (!off && wanted.size && !signal.aborted) {
        off = await getCurrentWindow().listen<Change>("codlero:file-changed",({payload})=>{
          if (signal.aborted || ![...roots.values()].some(r=>r.path === payload.projectPath)) return;
          if (!payload.path) {
            stale.add(payload.projectPath);
            clearTimeout(retry);
            retry = window.setTimeout(sync, 1500);
          }
          api.files(payload);
          window.dispatchEvent(new CustomEvent("codlero:file-changed",{detail:payload}));
          if (payload.projectPath === active?.path) changed(payload);
        });
      }
      if (signal.aborted || !wanted.size) { off?.(); off = undefined; return; }
      for (const projectPath of wanted) if (!watched.has(projectPath) && !signal.aborted) {
        try {
          await invoke("watch_project",{projectPath});
          watched.add(projectPath);
          if (stale.delete(projectPath)) {
            const detail: Change = { projectPath, path: "", kind: "modified" };
            window.dispatchEvent(new CustomEvent("codlero:file-changed", { detail }));
            if (projectPath === active?.path) changed(detail);
          }
        } catch (error) {
          failed = true;
          if (projectPath === active?.path) report("Überwachung wird erneut gestartet. " + error);
        }
      }
    } catch (error) { failed = true; report(String(error)); }
    if (failed && !signal.aborted) retry = window.setTimeout(sync,3000);
  });
  if (host) active = register(host);
  context.projectPath = ()=>{
    const current = hostPath();
    if (current !== host) {
      generation++;
      host = current;
      active = host ? register(host) : undefined;
    }
    return active?.path ?? "";
  };
  async function resume() {
    const token = generation;
    const desired = state.host === host ? state.active : "";
    const missing:string[] = [];
    for (const path of state.roots) {
      if (signal.aborted) return;
      if (path === host) continue;
      try { await inspect(path); } catch { missing.push(path); }
    }
    if (signal.aborted) return;
    ready = true;
    const restored = roots.get(desired) ?? active ?? roots.values().next().value;
    if (token === generation && restored && restored !== active) activate(restored);
    else render();
    if (missing.length) report("Nicht erreichbare Projektordner:\n" + missing.join("\n"));
  }
  window.addEventListener("pagehide",persist,{signal});
  return {
    render, resume, signal,
    expanded:(path:string)=>path ? state.expanded[rootFor(path).id] ?? [] : [],
    save(path:string, dirs:Set<string>) {
      if (path) { state.expanded[rootFor(path).id] = [...dirs]; persist(); }
    },
    dispose() {
      persist();
      controller.abort();
      context.projectPath = hostPath;
      void sync();
    }
  };
}
