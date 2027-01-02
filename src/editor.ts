import { windowStorage as localStorage } from "./window-storage.ts";
import "./editor.css";
import { visible, releasable, titles } from "./editor-performance";
import { recovery } from "./editor-recovery";
import { fileIcon, uiIcon } from "./explorer-icons";
import { invoke } from "@tauri-apps/api/core";
import type { EditorDocumentKey, EditorEngine } from "./editor-engine";
import { DocumentBuffer, readable, type FileData, type StorageIO } from "./editor-documents";
import { ProjectState, projectCache, type Direction } from "./editor-state";
import { movedPath, validPath } from "./editor-tabs";
import { languageFor, prepareRun } from "./editor-run";
import { Pane, splitter } from "./editor-split";

type Model = import("monaco-editor").editor.ITextModel;
type Entry = {buffer:DocumentBuffer; model:Model; listener:{dispose():void}};
type Location = EditorDocumentKey & {line?:number; column?:number};
type Change = EditorDocumentKey & {kind:"created"|"modified"|"deleted"|"moved"; oldPath?:string};

function element(tag:string, name:string, label = "") {
  const node = document.createElement(tag);
  node.className = "ed-" + name;
  node.textContent = label;
  return node;
}

function button(label:string, action:()=>unknown, icon = label) {
  const node = document.createElement("button");
  node.type = "button";
  node.title = label;
  node.setAttribute("aria-label",label);
  node.textContent = icon;
  node.onclick = () => action();
  return node;
}

function emit(name:string, detail:unknown) {
  window.dispatchEvent(new CustomEvent("codlero:" + name,{detail}));
}

function project(projectPath:string) {
  const key = "codlero.editor.v1/" + projectPath;
  let raw = null;
  try { if (projectPath) raw = localStorage.getItem(key); } catch { /* private window */ }
  const state = ProjectState.restore(raw);
  const io:StorageIO = {
    read:path => invoke<FileData>("read_file",{projectPath,path}),
    write:(path,text,expectedRevision) => invoke("write_file",{projectPath,path,text,expectedRevision}),
    saved:path => emit("file-saved",{projectPath,path})
  };
  return {projectPath,key,state,io,docs:new Map<string,Entry>(),pending:new Map<string,symbol>(),errors:new Map<string,string>()};
}
type Project = ReturnType<typeof project>;

export function createEditor(root:HTMLElement, context:{projectPath:()=>string}) {
  const projects = projectCache(project);
  let current = projects.get(context.projectPath());
  let disposed = false, rendering = false, timer = 0;
  let dragged = "", lastEvent = "";
  const controller = new AbortController();
  const options = {signal:controller.signal};
  const frame = element("div","frame");
  const tabs = element("div","tabs");
  tabs.setAttribute("aria-label","Geöffnete Dateien");
  const bar = element("div","bar");
  let running = false, projectVersion = 0;
  const play = button("Datei ausführen",runFile,"");
  play.className = "ed-play";
  play.append(uiIcon("play"));
  const crumbs = element("div","crumbs");
  const info = element("div","info");
  const warning = element("div","warning");
  warning.setAttribute("role","status");
  const grid = element("div","grid");
  const panes = [0,1].map(i => new Pane(i,() => activate(i),() => {
    if (!rendering && current.state.active === i) status();
    schedule();
  },schedule));
  const grip = splitter(grid,()=>current.state,()=>{ geometry(); schedule(); });
  grid.append(panes[0].node,grip,panes[1].node);
  bar.append(button("Speichern",save),button("Alle speichern",saveAll),
    button("Tab wieder öffnen (Strg+Umschalt+T)",reopen),
    button("Vertikal teilen",()=>split("vertical")),
    button("Horizontal teilen",()=>split("horizontal")),
    button("Eine Ansicht",()=>split("single")));
  (["save","save-all","undo","columns","rows","square"] as const).forEach((name,i) =>
    bar.children[i].replaceChildren(uiIcon(name)));
  const drafts = button("Lokale Entwürfe",manageDrafts,"◇");
  bar.append(drafts,play);

  function draftCount() {
    try {
      const count = recovery(window.localStorage).list(current.projectPath).length;
      drafts.textContent = count ? "◇" + count : "◇";
    } catch { drafts.textContent = "◇!"; }
  }

  async function manageDrafts() {
    const p = current, path = active(), entry = p.docs.get(path);
    const valid = () => !disposed && current === p && active() === path &&
      context.projectPath() === p.projectPath && p.docs.get(path) === entry;
    try {
      const store = recovery(window.localStorage);
      const list = store.list(p.projectPath);
      const old = list.find(d=>d.path === path);
      const doc = entry?.buffer;
      const saveLabel = old ? "Entwurf ersetzen" : "Entwurf sichern";
      const choices = doc?.dirty && doc.draftRevision && !doc.busy ? [saveLabel] : [];
      if (old) {
        if (doc?.savedRevision === old.revision) choices.push("Wiederherstellen");
        choices.push("Text kopieren","Entwurf löschen");
      }
      const others = list.filter(d=>d !== old);
      const choice = await ask("Lokale Entwürfe – " + path +
        ". Einmalige Sicherung im Klartext bis zur manuellen Löschung. Keine Geheimnisse sichern." +
        (old && old.revision !== doc?.draftRevision ? " Dateiversion abweichend oder unbekannt. Nur Kopieren möglich." : "") +
        (!old && !choices.length ? " Zum Sichern eine Datei bearbeiten." : ""),
        [...choices,...others.map(d=>"Öffnen: " + d.path)]);
      if (!valid() || !choice) return;
      const other = others.find(d=>"Öffnen: " + d.path === choice);
      if (other) open({projectPath:p.projectPath,path:other.path});
      else if (choice === saveLabel && doc?.dirty && doc.draftRevision && !doc.busy) {
        store.update(p.projectPath,path,old,{revision:doc.draftRevision,text:doc.text});
        persist(p);
      } else if (old && choice === "Text kopieren") await navigator.clipboard.writeText(old.text);
      else if (old && choice === "Entwurf löschen") store.update(p.projectPath,path,old);
      else if (old && choice === "Wiederherstellen" && doc) {
        await sync(p,doc);
        if (!valid()) return;
        if (!doc.restoreDraft(old)) throw new Error("Datei geändert. Entwurf separat kopieren.");
        render();
      }
    } catch (error) { await ask("Entwurfsaktion fehlgeschlagen. " + String(error),[]); }
    finally { if (!disposed) draftCount(); }
  }
  frame.append(tabs,bar,crumbs,warning,grid,info);
  root.append(frame);
  const sizes = new ResizeObserver(layout);
  panes.forEach(pane => sizes.observe(pane.node));

  function active() { return current.state.selected[current.state.active]; }
  function updatePlay() {
    const path = active(), doc = current.docs.get(path)?.buffer;
    const reason = running ? "Start wird vorbereitet" : !path ? "Keine Datei geöffnet"
      : !languageFor(path) ? "Nur .py, .js, .mjs und .cjs werden unterstützt"
      : !doc ? "Datei nicht verfügbar" : doc.conflict ? doc.issue : "";
    play.title = reason || "Datei ausführen";
    play.setAttribute("aria-disabled",String(!!reason));
    play.setAttribute("aria-label",reason ? "Datei ausführen – " + reason : play.title);
  }
  async function runFile() {
    const p = current, path = active(), doc = p.docs.get(path)?.buffer, version = projectVersion;
    if (!doc || running || play.getAttribute("aria-disabled") === "true") return;
    const valid = () => !disposed && version === projectVersion && p === current &&
      p.projectPath === context.projectPath() && active() === path && p.docs.get(path)?.buffer === doc;
    running = true;
    updatePlay();
    try {
      const event = await prepareRun(p.projectPath,doc,valid);
      if (valid()) {
        render();
        if (event && valid() && doc.savedRevision) window.dispatchEvent(event);
      }
    } finally {
      window.setTimeout(() => { running = false; if (!disposed) updatePlay(); },500);
    }
  }
  function capture() {
    panes.forEach((pane,i) => {
      const path = current.state.selected[i];
      if (!pane.model || current.docs.get(path)?.model !== pane.model) return;
      const pos = pane.capture();
      if (pos) current.state.positions[i].set(path,pos);
    });
  }
  function persist(p:Project) {
    if (!p.projectPath) return;
    if (p === current) capture();
    try { localStorage.setItem(p.key,p.state.snapshot()); } catch { /* keep session in memory */ }
  }
  function schedule() {
    if (disposed || rendering) return;
    clearTimeout(timer);
    timer = window.setTimeout(()=>persist(current),250);
  }
  function layout() {
    if (disposed) return;
    for (const pane of panes) {
      if (pane.node.hidden || !pane.engine) continue;
      const wide = pane.node.clientWidth >= 640;
      if (pane.node.dataset.wide !== String(wide)) {
        pane.node.dataset.wide = String(wide);
        pane.engine.editor.updateOptions({
          lineNumbersMinChars: wide ? 4 : 3, lineDecorationsWidth: 10,
          minimap: { enabled: wide, renderCharacters: false, maxColumn: 80 },
          padding: { top: 6, bottom: 6 },
        });
      }
      pane.engine.layout();
    }
  }
  function geometry() {
    const {direction,ratio} = current.state;
    grip.hidden = panes[1].node.hidden = direction === "single";
    grip.setAttribute("aria-orientation", direction === "horizontal" ? "horizontal" : "vertical");
    grip.setAttribute("aria-valuenow",String(ratio));
    grid.dataset.direction = direction;
    grid.style.setProperty("--split",ratio + "%");
    layout();
  }
  function status() {
    updatePlay();
    const path = active(), entry = current.docs.get(path);
    const pane = panes[current.state.active];
    if (!entry || pane.model !== entry.model) {
      info.textContent = "";
      lastEvent = "";
      return;
    }
    const pos = pane.engine?.editor.getPosition();
    const line = pos?.lineNumber ?? 1, column = pos?.column ?? 1;
    const language = entry.model.getLanguageId(), dirty = entry.buffer.dirty;
    info.textContent = [language,"UTF-8",entry.model.getEOL() === "\n" ? "LF" : "CRLF",
      "Zeile " + line + ", Spalte " + column,dirty ? "Ungespeichert" : ""].filter(Boolean).join("  ·  ");
    const detail = {projectPath:current.projectPath,path,line,column,language,dirty};
    const key = JSON.stringify(detail);
    if (lastEvent !== key) {
      lastEvent = key;
      emit("editor-active",detail);
    }
  }

  let tabSignature = "";
  function renderTabs() {
    const list = current.state.tabs, left = tabs.scrollLeft;
    // Skip rebuilding every tab on load completion and document sync.
    const signature = JSON.stringify([current.projectPath,active(),list.paths.map(path=>{
      const doc = current.docs.get(path)?.buffer;
      return [path,list.pinned.has(path),!!doc?.dirty,!!doc?.issue || current.errors.has(path)];
    })]);
    if (signature === tabSignature) return;
    tabSignature = signature;
    const labels = titles(list.paths);
    const children = list.paths.map((path,index) => {
      const node = element("div","tab");
      node.dataset.path = path;
      node.draggable = true;
      const doc = current.docs.get(path)?.buffer;
      const pinned = list.pinned.has(path);
      const issue = doc?.issue || current.errors.has(path);
      const label = path + (doc?.dirty ? " (ungespeichert)" : "") + (issue ? " (Problem)" : "");
      const select = button(label,()=>open({projectPath:current.projectPath,path}),"");
      select.append(fileIcon(path),element("span","filename",labels[index]));
      select.setAttribute("aria-pressed",String(path === active()));
      node.classList.toggle("is-active",path === active());
      node.classList.toggle("is-dirty",!!doc?.dirty);
      node.classList.toggle("has-issue",!!issue);
      const pin = button(pinned ? "Loslösen" : "Anheften",()=>{
        list.pin(path); renderTabs(); schedule();
        tabs.children[list.paths.indexOf(path)]?.querySelector<HTMLButtonElement>(".ed-pin")?.focus();
      },"");
      pin.className = "ed-pin";
      pin.setAttribute("aria-pressed",String(pinned));
      pin.append(uiIcon("pin"));
      const remove = button(path + " schließen",()=>close(current,path),"");
      remove.append(uiIcon("close"));
      node.append(select,pin,remove);
      node.ondragstart = event => {
        dragged = path;
        event.dataTransfer?.setData("text/plain",path);
      };
      node.ondragend = () => { dragged = ""; };
      node.ondragover = event => { if (dragged) event.preventDefault(); };
      node.ondrop = event => {
        if (!dragged) return;
        event.preventDefault();
        list.move(dragged,index);
        dragged = "";
        renderTabs(); schedule();
      };
      node.onkeydown = event => {
        if (!event.altKey || !["ArrowLeft","ArrowRight"].includes(event.key)) return;
        event.preventDefault();
        list.move(path,index + (event.key === "ArrowLeft" ? -1 : 1));
        renderTabs(); schedule();
        tabs.children[list.paths.indexOf(path)]?.querySelector("button")?.focus();
      };
      node.onauxclick = event => { if (event.button === 1) void close(current,path); };
      return node;
    });
    tabs.replaceChildren(...children);
    tabs.scrollLeft = left;
  }

  function trim(p:Project) {
    const keep = p === current ? visible(p.state) : new Set<string>();
    for (const path of p.pending.keys()) if (!keep.has(path)) p.pending.delete(path);
    for (const [path,entry] of p.docs) {
      if (keep.has(path) || !releasable(entry.buffer)) continue;
      p.docs.delete(path);
      release(entry);
    }
  }

  function render() {
    if (disposed) return;
    rendering = true;
    const p = current, state = p.state, path = active();
    geometry();
    panes.forEach((pane,i) => {
      const file = state.selected[i];
      const entry = p.docs.get(file);
      pane.node.classList.toggle("is-active",i === state.active);
      pane.node.setAttribute("aria-label","Ansicht " + (i + 1) + (file ? " · " + file : ""));
      const message = file ? p.errors.get(file) || "Datei wird geladen …" : "Datei im Explorer öffnen";
      pane.show(pane.node.hidden || !pane.engine ? undefined : entry?.model,state.positions[i].get(file),message);
      if (!file) {
        const empty = pane.node.querySelector(".ed-empty");
        const hints = element("div","hints");
        hints.append(element("strong","prompt",message),element("kbd","key","Strg + Umschalt + T"),"Letzten Tab wieder öffnen");
        empty?.replaceChildren(hints);
      }
    });
    rendering = false;
    trim(p);
    for (const file of visible(state)) {
      if (!p.docs.has(file) && !p.pending.has(file) && !p.errors.has(file)) void load(p,file);
    }
    renderTabs();
    const parts = path.split("/");
    const leaf = parts.pop();
    crumbs.replaceChildren();
    if (leaf) {
      if (parts.length) crumbs.append(element("span","folders",parts.join(" › ")),uiIcon("chevron-right"));
      crumbs.append(fileIcon(leaf),element("span","filename",leaf));
    }
    crumbs.title = path;
    const doc = p.docs.get(path)?.buffer;
    const issue = doc?.issue || p.errors.get(path);
    warning.hidden = !issue;
    warning.replaceChildren();
    if (issue) {
      warning.append(element("span","notice",issue));
      if (doc) {
        warning.append(button("Erneut laden",async () => {
          const version = p.docs.get(path)?.model.getVersionId();
          if (doc.dirty && await ask(path + " vom Datenträger laden und eigene Änderungen verwerfen?",["Verwerfen"]) !== "Verwerfen") return;
          if (version === p.docs.get(path)?.model.getVersionId()) await sync(p,doc,true);
        }));
        if (doc.dirty) warning.append(button("Text kopieren",async ()=>{
          try { await navigator.clipboard.writeText(doc.text); }
          catch { doc.issue = "Kopieren fehlgeschlagen. Text mit Strg+A und Strg+C sichern."; render(); }
        }));
      } else warning.append(button("Erneut versuchen",()=>load(p,path)));
    }
    status();
    schedule();
  }

  function activate(i:number) {
    if (disposed || rendering || panes[i].node.hidden || current.state.active === i) return;
    capture();
    current.state.active = i;
    render();
  }

  function bind(p:Project,buffer:DocumentBuffer,engine:EditorEngine) {
    const model = engine.acquireModel({projectPath:p.projectPath,path:buffer.path},buffer.text);
    const changed = () => {
      const before = buffer.dirty;
      buffer.edit(model.getValue(undefined,true));
      if (p === current && before !== buffer.dirty) { renderTabs(); status(); }
    };
    const listener = model.onDidChangeContent(changed);
    p.docs.set(buffer.path,{model,buffer,listener});
    changed();
  }

  function detach(model:Model) {
    rendering = true;
    panes.forEach(pane => { if (pane.model === model) pane.show(); });
    rendering = false;
  }

  function replace(p:Project,doc:DocumentBuffer,text:string) {
    const model = p.docs.get(doc.path)?.model;
    if (!model) return;
    if (p === current) capture();
    detach(model);
    model.setValue(text);
  }

  async function load(p:Project,path:string) {
    const id = Symbol();
    p.pending.set(path,id);
    p.errors.delete(path);
    try {
      const [engine,file] = await Promise.all([panes[0].ready(),p.io.read(path)]);
      if (disposed || p.pending.get(path) !== id) return;
      readable(file);
      const doc:DocumentBuffer = new DocumentBuffer(path,file,p.io,text=>replace(p,doc,text));
      bind(p,doc,engine);
    } catch (error) {
      if (p.pending.get(path) === id) p.errors.set(path,"Öffnen fehlgeschlagen · " + String(error));
    } finally {
      if (p.pending.get(path) === id) {
        p.pending.delete(path);
        if (p === current) render();
        jump();
      }
    }
  }

  let target: {project:Project; index:number; location:Location} | undefined;
  function jump() {
    if (!target || disposed || target.project !== current || target.index !== current.state.active) return;
    const {index,location} = target;
    const pane = panes[index];
    if (!pane.engine || !pane.model || active() !== location.path) return;
    target = undefined;
    if (Number.isFinite(location.line)) pane.engine.reveal(Math.max(1,location.line!),Number.isFinite(location.column) ? Math.max(1,location.column!) : 1);
    pane.engine.focus();
    status();
  }

  function open(location:Location) {
    if (!location?.projectPath || !validPath(location.path) || location.projectPath !== context.projectPath()) return;
    if (current.projectPath !== location.projectPath) refresh();
    capture();
    const p = current, state = p.state, path = location.path;
    state.tabs.open(path);
    state.selected[state.active] = path;
    target = {project:p,index:state.active,location};
    if (!p.docs.has(path) && !p.pending.has(path)) void load(p,path);
    render();
    tabs.querySelector(".is-active")?.scrollIntoView({block:"nearest",inline:"nearest"});
    jump();
  }

  function reopen() {
    const path = current.state.tabs.reopen();
    if (path) open({projectPath:current.projectPath,path});
  }

  function split(direction:Direction) {
    capture();
    const state = current.state;
    if (state.direction !== "single" && direction !== "single") {
      state.direction = direction;
      render();
      return;
    }
    const file = active();
    if (direction === "single" && state.active === 1) {
      state.selected[0] = file;
      const pos = state.positions[1].get(file);
      if (pos) state.positions[0].set(file,pos);
      panes[0].show();
    }
    if (direction !== "single" && state.direction === "single") state.selected[1] = file;
    state.direction = direction;
    state.active = direction === "single" ? 0 : 1;
    render();
    ensureSplit();
    if (file) open({projectPath:current.projectPath,path:file});
  }

  function ensureSplit() {
    const p = current;
    if (p.state.direction === "single" || panes[1].engine) return;
    void panes[1].ready().then(()=>{ render(); jump(); }).catch(error=>{
      if (disposed || current !== p) return;
      p.state.direction = "single";
      p.state.active = 0;
      render();
      warning.hidden = false;
      warning.textContent = "Zweite Ansicht konnte nicht geladen werden · " + String(error);
    });
  }

  async function sync(p:Project,doc:DocumentBuffer,discard = false) {
    await doc.sync(discard);
    if (p === current) render();
    else trim(p);
  }

  async function write(p:Project,doc:DocumentBuffer) {
    await doc.save();
    if (p === current) render();
    else trim(p);
  }
  async function save() {
    const entry = current.docs.get(active());
    if (entry) await write(current,entry.buffer);
  }
  async function saveAll() {
    const p = current;
    await Promise.all([...p.docs.values()].filter(entry=>entry.buffer.dirty || entry.buffer.busy)
      .map(entry=>write(p,entry.buffer)));
    const failed = [...p.docs.values()].find(entry=>entry.buffer.dirty && entry.buffer.issue);
    if (failed && p === current) open({projectPath:p.projectPath,path:failed.buffer.path});
  }

  let dialog:HTMLDialogElement|undefined;
  function ask(message:string,choices:string[]) {
    if (dialog || disposed) return Promise.resolve("");
    return new Promise<string>(resolve => {
      const box = document.createElement("dialog");
      dialog = box;
      box.className = "ed-dialog";
      box.setAttribute("aria-label",message);
      box.append(element("p","question",message));
      const cancel = button("Abbrechen",()=>box.close());
      cancel.autofocus = true;
      box.append(...choices.map(choice=>button(choice,()=>box.close(choice))),cancel);
      box.onclose = () => {
        dialog = undefined;
        box.remove();
        resolve(box.returnValue);
      };
      document.body.append(box);
      box.showModal();
    });
  }

  async function confirm(p:Project,entry:Entry) {
    const {buffer,model} = entry;
    await buffer.idle();
    if (disposed || model.isDisposed()) return false;
    if (!buffer.dirty && !buffer.conflict) return true;
    const token = buffer.closeToken;
    if (buffer.conflict) {
      const version = model.getVersionId();
      const choice = await ask(buffer.path + " – " + buffer.issue + " Lokale Fassung verwerfen?",["Verwerfen"]);
      return choice === "Verwerfen" && !disposed && !model.isDisposed() &&
        version === model.getVersionId() && token === buffer.closeToken && !buffer.busy;
    }
    const version = model.getVersionId();
    const choice = await ask("Änderungen an " + p.projectPath + "/" + buffer.path + " speichern?"
      + (buffer.issue ? " " + buffer.issue : ""),["Speichern","Verwerfen"]);
    if (disposed || model.isDisposed() || model.getVersionId() !== version || token !== buffer.closeToken || buffer.busy) return false;
    if (choice === "Verwerfen") return true;
    if (choice !== "Speichern") return false;
    await write(p,buffer);
    if (buffer.dirty && buffer.issue) await ask("Speichern fehlgeschlagen · " + buffer.issue,[]);
    return !buffer.dirty && !buffer.conflict && !buffer.busy;
  }

  async function beforeClose() {
    if (dialog) return false;
    const checked = new Map<Entry,string>();
    for (const p of projects.all.values()) {
      persist(p);
      for (const entry of p.docs.values()) {
        const token = entry.buffer.closeToken;
        if (!await confirm(p,entry)) return false;
        if (!entry.model.isDisposed()) checked.set(entry,token);
      }
    }
    for (const p of projects.all.values()) for (const entry of p.docs.values()) {
      if (entry.buffer.busy || ((entry.buffer.dirty || entry.buffer.conflict) && checked.get(entry) !== entry.buffer.closeToken)) return false;
    }
    return true;
  }

  function release(entry:Entry) {
    entry.buffer.invalidate();
    entry.listener.dispose();
    detach(entry.model);
    panes[0].engine!.releaseModel(entry.model);
  }

  async function close(p:Project,path:string) {
    const entry = p.docs.get(path);
    if (entry && !await confirm(p,entry)) return;
    if (disposed || entry !== p.docs.get(path)) return;
    if (p === current) capture();
    p.pending.delete(path);
    p.errors.delete(path);
    p.state.positions.forEach(map=>map.delete(path));
    if (entry) {
      p.docs.delete(path);
      release(entry);
    }
    const {tabs,selected} = p.state;
    const index = tabs.paths.indexOf(path);
    tabs.close(path);
    selected.forEach((value,i)=>{
      if (value === path) selected[i] = tabs.paths[Math.min(index,tabs.paths.length - 1)] || "";
    });
    if (p === current) render();
    persist(p);
  }

  function external(change:Change) {
    const p = projects.all.get(change?.projectPath);
    if (!p || !validPath(change.path)) return;
    const {state} = p;
    const from = change.kind === "moved" && validPath(change.oldPath) ? change.oldPath : change.path;
    if (p === current) capture();
    for (const path of [...state.tabs.paths]) {
      const matches = path === from || path.startsWith(from + "/");
      if (!matches && path !== change.path) continue;
      const entry = p.docs.get(path);
      const next = matches ? movedPath(path,from,change.path) : path;
      if (change.kind === "deleted" || (next !== path && state.tabs.paths.includes(next))) {
        const message = change.kind === "deleted" ? "Datei gelöscht. Inhalt bleibt im Editor." : "Verschoben nach " + next + ". Ziel bereits geöffnet.";
        p.pending.delete(path);
        if (entry) entry.buffer.invalidate(message);
        else p.errors.set(path,message);
        continue;
      }
      if (next !== path) {
        p.pending.delete(path);
        p.errors.delete(path);
        state.tabs.paths[state.tabs.paths.indexOf(path)] = next;
        if (state.tabs.pinned.delete(path)) state.tabs.pinned.add(next);
        state.selected.forEach((value,i)=>{
          if (value === path) state.selected[i] = next;
          const map = state.positions[i], pos = map.get(path);
          if (pos) { map.set(next,pos); map.delete(path); }
        });
        if (entry) {
          const buffer = entry.buffer;
          p.docs.delete(path);
          release(entry);
          buffer.path = next;
          bind(p,buffer,panes[0].engine!);
        }
      }
      if (entry) void sync(p,entry.buffer);
      else if (p === current && visible(state).has(next)) void load(p,next);
      else p.errors.delete(next);
    }
    if (p === current) render();
    else persist(p);
  }

  let initialized = false;
  function refresh() {
    if (disposed) return;
    const projectPath = context.projectPath();
    if (initialized && current.projectPath === projectPath) { layout(); return; }
    projectVersion++;
    if (initialized) {
      persist(current);
      target = undefined;
      panes.forEach(pane=>pane.show());
      current.pending.clear();
    }
    initialized = true;
    const previous = current;
    current = projects.get(projectPath);
    if (previous !== current) trim(previous);
    current.errors.clear();
    draftCount();
    render();
    // Monaco tracks the first created view until a pane receives focus.
    if (current.state.active === 1) ensureSplit();
    for (const entry of current.docs.values()) void sync(current,entry.buffer);
    if (current.state.active === 0) ensureSplit();
  }

  function listen<T>(name:string,handler:(detail:T,event:Event)=>void) {
    window.addEventListener("codlero:" + name,event=>handler((event as CustomEvent<T>).detail,event),options);
  }
  listen("editor-refresh",refresh);
  listen<{projectPath:string;paths:string[];respond:(paths:string[])=>void}>("editor-dirty",detail=>{
    const p = projects.all.get(detail.projectPath);
    if (!p || !Array.isArray(detail.paths) || !detail.paths.every(validPath)) return;
    const dirty = [...p.docs].filter(([path,entry])=>!releasable(entry.buffer) &&
      detail.paths.some(root=>path === root || path.startsWith(root + "/")));
    detail.respond(dirty.map(([path])=>path));
  });
  listen<Location>("open-file",open);
  listen<Change>("file-changed",external);
  listen<{waitUntil:(result:Promise<boolean>)=>void}>("editor-before-close",detail=>detail.waitUntil(beforeClose()));
  listen<EditorDocumentKey & {checked:boolean}>("editor-is-open",(detail,event)=>{
    detail.checked = true;
    if (projects.all.get(detail.projectPath)?.state.tabs.paths.includes(detail.path)) event.preventDefault();
  });
  window.addEventListener("beforeunload",event=>{
    persist(current);
    for (const p of projects.all.values()) for (const entry of p.docs.values()) {
      if (entry.buffer.dirty || entry.buffer.conflict) { event.preventDefault(); event.returnValue = true; return; }
    }
  },options);
  root.addEventListener("keydown",event=>{
    if (event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (event.shiftKey ? key !== "t" : key !== "s") return;
    event.preventDefault();
    event.stopPropagation();
    if (key === "s") void save();
    else reopen();
  },{...options,capture:true});
  refresh();

  function dispose() {
    if (disposed) return;
    persist(current);
    disposed = true;
    clearTimeout(timer);
    sizes.disconnect();
    controller.abort();
    dialog?.close();
    for (const p of projects.all.values()) {
      p.pending.clear();
      p.docs.forEach(release);
      p.docs.clear();
    }
    projects.all.clear();
    panes.forEach(pane=>pane.dispose());
    frame.remove();
  }
  return {refresh,layout,save,saveAll,dispose};
}
