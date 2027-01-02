import { Channel, invoke } from "@tauri-apps/api/core";
import { current, type Scope, type Update } from "../project-search-core";
import { historyStack, openPlace, score, type Root, type Place } from "./history";

export function navigation(panel: HTMLElement, roots: () => Root[], fallback: () => boolean, signal: AbortSignal) {
  const toolbar = document.createElement("nav");
  toolbar.setAttribute("aria-label", "Projektnavigation");
  toolbar.innerHTML = `<div class="ps-row"><button title="Zurück (Alt+Links)" aria-label="Zurück">←</button>
    <button title="Vorwärts (Alt+Rechts)" aria-label="Vorwärts">→</button>
    <button title="Strg+P">Datei öffnen</button><button>Symbole</button></div>
    <div class="ps-crumb"></div>`;
  panel.prepend(toolbar);
  const [back, next, quick, symbols] = toolbar.querySelectorAll("button");
  const crumb = toolbar.querySelector<HTMLElement>(".ps-crumb")!;
  const dialog = document.createElement("dialog");
  dialog.className = "project-search ps-picker";
  dialog.setAttribute("aria-label", "Datei öffnen");
  dialog.innerHTML = `<div class="ps-row"><input aria-label="Dateiname" placeholder="Dateiname oder Pfad"><button>Schließen</button></div>
    <output aria-live="polite"></output><div class="ps-list"></div>`;
  document.body.append(dialog);
  const input = dialog.querySelector("input")!;
  const list = dialog.querySelector<HTMLElement>(".ps-list")!;
  const status = dialog.querySelector("output")!;
  const sessions = new Map<string, Scope>();
  let history = historyStack();
  let items: Place[] = [], shown: Place[] = [], selected = 0, timer = 0, revision = 0;
  let ranking = false;
  let warnings: string[] = [];
  let folder: Place | undefined;

  function update() {
    back.disabled = !history.can(-1);
    next.disabled = !history.can(1);
    crumb.replaceChildren();
    const place = history.current;
    if (!place) return;
    const root = roots().find(r => r.id === place.rootId);
    const parts = place.path.split("/");
    for (const [i, label] of [root?.name, ...parts].entries()) {
      if (!label) continue;
      const button = document.createElement("button");
      button.textContent = label;
      button.onclick = () => i === parts.length ? go(history.current) :
        show({ rootId: place.rootId, path: parts.slice(0, i).join("/") });
      if (crumb.childNodes.length) crumb.append(" › ");
      crumb.append(button);
    }
  }

  function go(place: Place) {
    if (dialog.open) dialog.close();
    history.record(place);
    update();
    openPlace(window, place, fallback());
  }
  function move(step: -1 | 1) {
    const place = history.move(step);
    if (place) go(place);
  }
  back.onclick = () => move(-1);
  next.onclick = () => move(1);
  symbols.onclick = async () => {
    const editor = (await import("../editor-api.ts")).getActiveEditor();
    const action = editor?.getAction("editor.action.quickOutline");
    if (signal.aborted) return;
    if (!editor || !action?.isSupported()) {
      crumb.textContent = "Keine Symbolübersicht für diese Datei verfügbar.";
      return;
    }
    editor.focus();
    await action.run();
  };

  function highlight() {
    for (const [i, button] of list.querySelectorAll("button").entries()) {
      button.setAttribute("aria-current", String(i === selected));
      if (i === selected) button.scrollIntoView({ block: "nearest" });
    }
  }
  function rank() {
    timer = 0;
    ranking = true;
    const token = ++revision;
    const query = input.value.trim().replaceAll('\\', '/');
    const best: { item: Place; weight: number }[] = [];
    let cursor = 0;
    function chunk() {
      if (token !== revision || !dialog.open) return;
      const until = Math.min(items.length, cursor + 2000);
      for (; cursor < until; cursor++) {
        const item = items[cursor];
        if (folder && (item.rootId !== folder.rootId ||
          (folder.path && !item.path.startsWith(folder.path + "/")))) continue;
        const weight = score(item.path, query);
        if (Number.isFinite(weight)) best.push({ item, weight });
      }
      best.sort((a, b) => b.weight - a.weight);
      best.splice(60);
      if (cursor < items.length) {
        window.setTimeout(chunk, 0);
        return;
      }
      ranking = false;
      const previous = shown[selected];
      shown = best.map(b => b.item);
      selected = Math.max(0, shown.indexOf(previous));
      list.replaceChildren(...shown.map(item => {
        const button = document.createElement("button");
        button.textContent = label(item.rootId) + item.path;
        button.onclick = () => go(item);
        return button;
      }));
      highlight();
      status.textContent = [folder?.path, items.length + " Dateien", sessions.size ? "Lädt…" :
        shown.length ? "Beste " + shown.length : "Keine Treffer", ...warnings].filter(Boolean).join(" · ");
    }
    chunk();
  }
  function label(id: string) {
    const root = roots().find(r => r.id === id);
    if (!root || roots().length === 1) return "";
    return (roots().some(r => r.id !== id && r.name === root.name) ? root.path : root.name) + " / ";
  }
  function clear() {
    revision++;
    ranking = false;
    window.clearTimeout(timer);
    timer = 0;
    for (const scope of sessions.values()) void invoke("project_search_cancel", { ...scope }).catch(() => {});
    sessions.clear();
    items = [];
    shown = [];
    warnings = [];
    list.replaceChildren();
  }
  function show(dir?: Place) {
    clear();
    folder = dir;
    input.value = "";
    input.maxLength = 256;
    if (!dialog.open) dialog.showModal();
    input.focus();
    if (roots().length > 32) warnings.push("Nur die ersten 32 Projekte");
    for (const root of roots().slice(0, 32)) {
      if (dir && dir.rootId !== root.id) continue;
      const scope = { projectPath: root.path, requestId: crypto.randomUUID() };
      sessions.set(root.id, scope);
      const onEvent = new Channel<Update>();
      onEvent.onmessage = event => {
        if (!current(sessions.get(root.id) ?? null, event, root.path)) return;
        for (const file of event.files) {
          if (items.length >= 100000) {
            warnings.push("Dateilimit erreicht");
            for (const active of sessions.values()) void invoke("project_search_cancel", { ...active }).catch(() => {});
            sessions.clear();
            rank();
            return;
          }
          items.push({ rootId: root.id, path: file.path });
        }
        if (event.kind !== "results") {
          sessions.delete(root.id);
          if (event.kind !== "done") warnings.push(root.name + " " + (event.message || event.kind));
          void invoke("project_search_cancel", { ...scope }).catch(() => {});
        }
        if (!timer && !ranking) timer = window.setTimeout(rank, 90);
      };
      void invoke("project_search_start", { request: { ...scope, pathsOnly: true, query: ".",
        regex: false, wholeWord: false, caseSensitive: false, include: [], exclude: [] }, onEvent })
        .catch(error => {
          if (sessions.get(root.id) !== scope) return;
          sessions.delete(root.id);
          warnings.push(root.name + " " + String(error));
          rank();
        });
    }
    rank();
  }
  quick.onclick = () => show();
  input.oninput = () => {
    shown = [];
    list.replaceChildren();
    window.clearTimeout(timer);
    rank();
  };
  dialog.querySelector("button")!.onclick = () => dialog.close();
  dialog.onclose = () => { if (!dialog.open) clear(); };
  input.onkeydown = e => {
    if (!shown.length || e.isComposing) return;
    if (e.key === "Enter") { e.preventDefault(); go(shown[selected]); }
    else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      selected = (selected + (e.key === "ArrowUp" ? -1 : 1) + shown.length) % shown.length;
      highlight();
    }
  };
  window.addEventListener("keydown", e => {
    if (e.defaultPrevented || e.isComposing || e.shiftKey || document.querySelector("dialog[open]") ||
      (e.target instanceof Element && e.target.closest("#terminal-panel"))) return;
    if (!e.altKey && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "p") {
      e.preventDefault();
      show();
    } else if (e.altKey && !e.ctrlKey && !e.metaKey && ["ArrowLeft","ArrowRight"].includes(e.key) &&
        !(e.target instanceof Element && e.target.closest("input,textarea,[contenteditable]") && !e.target.closest(".monaco-editor"))) {
      const step = e.key === "ArrowLeft" ? -1 : 1;
      if (history.can(step)) {
        e.preventDefault();
        move(step);
      }
    }
  }, { signal, capture: true });
  signal.addEventListener("abort", () => { clear(); dialog.remove(); });
  update();
  return { go, label, reset() {
    clear();
    if (dialog.open) dialog.close();
    history = historyStack();
    update();
  }, record(place: Place, cursor = false) {
    if (!place?.path || !roots().some(r => r.id === place.rootId)) return;
    const previous = history.current;
    // The workspace also publishes normal cursor motion. Preserve explicit jumps from go().
    cursor ||= previous?.path === place.path && previous.rootId === place.rootId &&
      Math.abs((previous.line ?? 1) - (place.line ?? 1)) <= 1;
    history.record(place, cursor);
    if (previous?.path === place.path && previous.rootId === place.rootId && cursor && crumb.childElementCount) return;
    update();
  }, change(id: string, path: string, oldPath?: string) {
    history.change(id, path, oldPath);
    update();
  }, invalidate() {
    if (dialog.open) {
      const query = input.value;
      show(folder);
      input.value = query;
      rank();
    }
  } };
}
