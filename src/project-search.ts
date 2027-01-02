/// <reference types="vite/client" />
import { Channel, invoke } from "@tauri-apps/api/core";
import {
  current,
  patterns,
  safeToWrite,
  selections,
  type Group,
  type Report,
  type Scope,
  type Update,
} from "./project-search-core";
import "./project-search.css";
import { navigation } from "./navigation/picker";
import { clean, emit, workspaceEvents, type Root } from "./navigation/history";

type Result = Group & { rootId: string; scope: Scope };

const sharedIcons = Object.values(import.meta.glob<{
  icon(name: string, size?: number): SVGSVGElement
}>("./ui-icon[s].ts", { eager: true }))[0]

export function createProjectSearch(
  root: HTMLElement,
  context: { projectPath: () => string },
) {
  const panel = document.createElement("section");
  panel.className = "project-search";
  panel.innerHTML = `
    <form>
      <div class="ps-row"><input type="search" aria-label="Projekt durchsuchen" placeholder="Projekt durchsuchen" autocomplete="off">
        <button type="submit">Suchen</button><button type="button" data-stop hidden>Stopp</button></div>
      <div class="ps-row ps-options">
        <button type="button" aria-pressed="false" title="Groß- und Kleinschreibung beachten" aria-label="Groß- und Kleinschreibung beachten">Aa</button>
        <button type="button" aria-pressed="false" title="Ganze Wörter" aria-label="Ganze Wörter">Wort</button>
        <button type="button" aria-pressed="false" title="Regulärer Ausdruck" aria-label="Regulärer Ausdruck">.*</button>
        <button type="button" aria-expanded="false">Ersetzen</button>
      </div>
      <div class="ps-row" data-replace hidden>
        <input aria-label="Ersetzen durch" placeholder="Ersetzen durch" title="Bei Regex sind $1, $2, $name und $$ möglich">
        <button type="button" data-all>Auswahl prüfen</button>
      </div>
      <details class="ps-filter"><summary>Dateifilter</summary>
        <input aria-label="Einschließen" placeholder="Einschließen, z. B. src/, *.ts">
        <input aria-label="Ausschließen" placeholder="Ausschließen, z. B. dist/, *.log">
        <small>Kommagetrennte Muster · .gitignore aktiv · UTF-8 bis 1 MiB · leere Treffer entfallen</small>
      </details>
    </form>
    <output aria-live="polite"></output>
    <div class="ps-note" role="status"></div>
    <div class="ps-review" hidden><div class="ps-row"><button data-confirm></button><button data-back>Zurück</button></div></div>
    <div class="ps-list"></div>`;
  root.append(panel);
  const [query, replacement, include, exclude] =
    panel.querySelectorAll("input");
  const [submit, stop, sensitive, word, regex, toggle, all, confirm, back] =
    panel.querySelectorAll("button");
  if (sharedIcons) {
    submit.setAttribute("aria-label", "Suchen");
    submit.title = "Suchen";
    submit.replaceChildren(sharedIcons.icon("search"));
  }
  const list = panel.querySelector<HTMLElement>(".ps-list")!;
  const note = panel.querySelector<HTMLElement>(".ps-note")!;
  const status = panel.querySelector("output")!;
  const review = panel.querySelector<HTMLElement>(".ps-review")!;
  const replaceRow = panel.querySelector<HTMLElement>("[data-replace]")!;
  const form = panel.querySelector("form")!;
  const selection = document.createElement("button");
  selection.type = "button";
  selection.onclick = () => {
    if (omitted.size) omitted.clear();
    else for (const file of groups) for (const hit of file.matches) omitted.add(hit);
    resetView();
    selection.focus();
  };
  replaceRow.append(selection);
  const listeners = new AbortController();
  let project = context.projectPath(),
    timer = 0, generation = 0;
  let workspace: Root[] | undefined;
  let rootSignature = "";
  const roots = () => workspace ?? (project ? [{ id: project, path: project, name: project }] : []);
  const nav = navigation(panel, roots, () => !workspace, listeners.signal);
  const sessions = new Map<string, Scope>();
  let invalidation = 0;
  let groups: Result[] = [], pending: Result[] = [];
  let count = 0, searching = false, writing = false, disposed = false, ready = false;
  const dirty = new Set<string>();
  const omitted = new Set<Group["matches"][number]>();
  const valid = (file: Result) => !disposed && sessions.get(file.rootId) === file.scope &&
    (!!workspace || context.projectPath() === project);
  const pressed = (b: HTMLButtonElement) =>
    b.getAttribute("aria-pressed") === "true";

  function controls() {
    selection.hidden = !review.hidden || !ready;
    selection.textContent = omitted.size ? "Alle auswählen" : "Alle abwählen";
    all.textContent = count ? "Vorschau (" + (count - omitted.size) + ")" : "Vorschau";
    stop.hidden = !searching;
    submit.hidden = searching;
    all.disabled = !ready || count === omitted.size || writing || !review.hidden;
    for (const input of form.querySelectorAll("input,button:not([data-all])")) {
      input.toggleAttribute("disabled", writing);
    }
    confirm.disabled = back.disabled = writing;
    panel.setAttribute("aria-busy", String(searching || writing));
  }

  function cancel() {
    window.clearTimeout(timer);
    generation++;
    for (const scope of sessions.values())
      void invoke("project_search_cancel", { ...scope }).catch(() => {});
    sessions.clear();
    omitted.clear();
    searching = ready = false;
    pending = [];
    review.hidden = true;
    controls();
  }

  function render(group: Result, preview = false) {
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent =
      nav.label(group.rootId) + group.path +
      " (" +
      group.matches.length +
      ")" +
      (!workspace && dirty.has(group.path) ? " · ungespeichert" : "");
    summary.title = group.path;
    details.append(summary);
    let index = 0;
    const more = document.createElement("button");
    more.textContent = "Weitere Treffer";
    function page() {
      more.remove();
      for (const hit of group.matches.slice(index, index + 80)) {
        index++;
        const row = document.createElement("div");
        row.className = "ps-row";
        const link = document.createElement("button");
        link.className = "ps-hit";
        link.title = group.path + " · " + hit.line + ":" + hit.column;
        const n = document.createElement("small");
        n.textContent = `${hit.line}:${hit.column}`;
        const mark = document.createElement("mark");
        const { offset, length, preview: text } = hit;
        mark.textContent = text.slice(offset, offset + length);
        const code = document.createElement("code");
        code.append(text.slice(0, offset), mark, text.slice(offset + length));
        link.append(n, code);
        link.onclick = () => nav.go({ rootId: group.rootId, path: group.path, line: hit.line, column: hit.column });
        if (!preview && !replaceRow.hidden) {
          const box = document.createElement("input");
          box.type = "checkbox";
          box.checked = !omitted.has(hit);
          box.setAttribute("aria-label", "Auswählen " + link.title);
          box.onchange = () => {
            generation++;
            if (box.checked) omitted.delete(hit);
            else omitted.add(hit);
            controls();
          };
          row.append(box);
        }
        row.append(link);
        if (preview) {
          const after = document.createElement("ins");
          after.textContent = hit.replacement || "Löschen";
          code.insertBefore(after, mark.nextSibling);
        } else if (!replaceRow.hidden) {
          const single = document.createElement("button");
          if (sharedIcons) single.append(sharedIcons.icon("replace"));
          else single.textContent = "↔";
          single.title = "Treffer ersetzen …";
          single.setAttribute("aria-label", single.title);
          single.onclick = () => void prepare([{ ...group, matches: [hit] }]);
          row.append(single);
        }
        details.append(row);
      }
      if (index < group.matches.length) details.append(more);
    }
    more.onclick = page;
    details.ontoggle = () => {
      if (details.open && !index) page();
    };
    if (list.childElementCount < 4) {
      details.open = true;
      page();
    }
    list.append(details);
  }

  function resetView() {
    generation++;
    if (!review.hidden) status.textContent = count + " Treffer";
    pending = [];
    review.hidden = true;
    list.replaceChildren();
    for (const group of groups) render(group);
    controls();
  }

  function schedule(delay = 220, keepNote = false) {
    cancel();
    groups = [];
    count = 0;
    list.replaceChildren();
    if (!keepNote) note.textContent = "";
    if (disposed || !roots().length || !query.value) {
      controls();
      status.textContent = roots().length
        ? "Suchbegriff eingeben"
        : "Kein Projekt geöffnet";
      return;
    }
    status.textContent = "Suche läuft .";
    searching = true;
    controls();
    timer = window.setTimeout(start, delay);
  }

  function start() {
    if (disposed || (!workspace && project !== context.projectPath())) return;
    const queue = roots().slice(0, 32);
    const warnings = roots().length > queue.length ? ["Nur die ersten 32 Projekte"] : [];
    let running = 0, skipped = 0, limited = false;
    function pump() {
      while (!limited && running < 4 && queue.length) launch(queue.shift()!);
      searching = running > 0;
      ready = !searching && count > 0;
      status.textContent = [searching ? "Suche läuft" : "", count + " Treffer in " + groups.length + " Dateien",
        limited ? "Trefferlimit erreicht" : "", skipped ? skipped + " übersprungen" : "", ...warnings]
        .filter(Boolean).join(" · ");
      controls();
    }
    function launch(root: Root) {
      running++;
      const scope = { projectPath: root.path, requestId: crypto.randomUUID() };
      sessions.set(root.id, scope);
      const onEvent = new Channel<Update>();
      let done = false;
      onEvent.onmessage = event => {
        if (done || !current(sessions.get(root.id) ?? null, event, root.path) ||
            (!workspace && context.projectPath() !== project)) return;
        for (const file of event.kind === "cancelled" ? [] : event.files) {
          if (count >= 5000) break;
          const matches = file.matches.slice(0, 5000 - count);
          const result = { ...file, matches, rootId: root.id, scope };
          groups.push(result);
          count += matches.length;
          render(result);
        }
        limited ||= count >= 5000 || event.kind === "limited";
        if (event.kind !== "results") {
          done = true;
          running--;
          skipped += event.skipped;
          if (event.kind === "error" || event.kind === "cancelled")
            warnings.push(root.name + " · " + (event.message || event.kind));
        }
        pump();
      };
      const request = { ...scope, query: query.value, regex: pressed(regex),
        caseSensitive: pressed(sensitive), wholeWord: pressed(word),
        include: patterns(include.value), exclude: patterns(exclude.value) };
      void invoke("project_search_start", { request, onEvent }).catch(error => {
        onEvent.onmessage({ ...scope, kind: "error", message: String(error), skipped: 0, files: [] });
      }).finally(() => {
        // Cancellation may have reached Tauri before the async start registered its session.
        if (sessions.get(root.id) !== scope)
          void invoke("project_search_cancel", { ...scope }).catch(() => {});
      });
    }
    pump();
  }

  function replace(scope: Scope, files: Group[], preview: boolean) {
    return invoke<Report>("project_search_replace", {
      request: {
        ...scope,
        files: selections(files),
        preview,
        replacement: replacement.value,
      },
    });
  }

  async function prepare(files: Result[]) {
    if (!ready || writing || !review.hidden || !files.length || !files.every(valid)) return;
    const token = ++generation;
    note.textContent = "Änderungen werden geprüft …";
    try {
      const preview: Result[] = [];
      const issues: string[] = [];
      for (const [rootId, scope] of sessions) {
        const batch = files.filter(f => f.scope === scope);
        if (!batch.length) continue;
        const report = await replace(scope, batch, true);
        if (token !== generation || !valid(batch[0])) return;
        preview.push(...report.files.map(file => ({ ...file, rootId, scope })));
        issues.push(...report.errors.map(e => nav.label(rootId) + e));
      }
      pending = preview;
      note.textContent = issues.join("\n");
      if (!pending.length) return;
      list.replaceChildren();
      for (const file of pending) render(file, true);
      const total = pending.reduce((n, f) => n + f.matches.length, 0);
      confirm.textContent = total + " Treffer jetzt ersetzen";
      review.hidden = false;
      status.textContent = "Vorschau · " + pending.length + " Dateien · Ungespeicherte Dateien werden übersprungen";
      controls();
      back.focus();
    } catch (e) {
      if (token === generation) note.textContent = String(e);
    }
  }

  async function apply() {
    if (writing || !pending.length || !pending.every(valid)) return;
    writing = true;
    controls();
    const issues: string[] = [];
    let changed = 0;
    const token = generation;
    try {
      const api = workspace ? null : await import("./editor-api.ts");
      const monaco = await api?.getMonaco();
      for (const file of pending) {
        if (token !== generation || !valid(file)) break;
        const { rootId, path, scope } = file;
        const allowed = workspace ? clean(window, rootId, path) :
          !!monaco && !dirty.has(path) && safeToWrite(window, project, path,
            [...monaco.editor.getModels(), api?.getActiveEditor()?.getModel()]
              .filter(m => m?.uri.scheme === "file").map(m => m!.uri.fsPath));
        if (!allowed) {
          issues.push(nav.label(rootId) + path + " · geöffnet, ungespeichert oder Editorstatus unbekannt");
          continue;
        }
        if (!valid(file) || token !== generation) break;
        const report = await replace(scope, [file], false);
        issues.push(...report.errors.map(e => nav.label(rootId) + e));
        for (const name of report.changed) {
          changed++;
          const change = { path: name, kind: "modified" };
          emit(window, "files-changed", { rootId, changes: [change] });
          if (api) emit(window, "file-changed", { projectPath: scope.projectPath, ...change });
        }
      }
    } catch (e) {
      issues.push("Vorgang gestoppt · " + String(e));
    } finally {
      writing = false;
      if (!disposed) {
        note.textContent = [changed + " Dateien gespeichert", ...issues].join("\n");
        schedule(0, true);
      }
    }
  }

  function mode(value: boolean) {
    toggle.setAttribute("aria-expanded", String(value));
    replaceRow.hidden = !value;
    resetView();
  }
  form.onsubmit = (e) => {
    e.preventDefault();
    schedule(0);
  };
  for (const field of [query, include, exclude])
    field.oninput = () => schedule();
  replacement.oninput = () => {
    generation++;
    if (!review.hidden) resetView();
  };
  for (const button of [sensitive, word, regex])
    button.onclick = () => {
      button.setAttribute("aria-pressed", String(!pressed(button)));
      schedule();
    };
  toggle.onclick = () => mode(Boolean(replaceRow.hidden));
  stop.onclick = () => {
    cancel();
    status.textContent = "Suche abgebrochen · " + count + " Treffer";
  };
  all.onclick = () => void prepare(groups.map(file => ({
    ...file, matches: file.matches.filter(hit => !omitted.has(hit))
  })).filter(file => file.matches.length));
  back.onclick = () => {
    resetView();
    replacement.focus();
  };
  confirm.onclick = () => void apply();
  panel.onkeydown = (e) => {
    if (e.key === "Escape" && !writing) {
      if (!review.hidden) back.click();
      else if (searching) stop.click();
    }
  };
  for (const name of [
    "codlero:editor-active",
    "codlero:file-saved",
    "codlero:file-changed",
  ]) {
    window.addEventListener(
      name,
      (e) => {
        const d = (e as CustomEvent).detail;
        if (workspace || !d || d.projectPath !== project) return;
        if (name === "codlero:editor-active") {
          nav.record({ rootId: project, path: d.path, line: d.line, column: d.column }, true);
          if (d.dirty) dirty.add(d.path);
          else dirty.delete(d.path);
          return;
        }
        if (name === "codlero:file-saved") dirty.delete(d.path);
        if (!writing && query.value) schedule(350, true);
      },
      { signal: listeners.signal },
    );
  }
  function refresh() {
    if (disposed) return;
    if (project !== context.projectPath()) {
      project = context.projectPath();
      if (workspace) return;
      nav.reset();
      dirty.clear();
      replacement.value = "";
      schedule(0);
    } else if (!writing && !searching) schedule(0);
  }
  workspaceEvents(window, listeners.signal, {
    workspace(next, active) {
      const reset = rootSignature !== JSON.stringify(next);
      rootSignature = JSON.stringify(next);
      workspace = next;
      if (reset) {
        nav.reset();
        dirty.clear();
        schedule(0);
      }
      workspace = [...next].sort((a,b) => Number(b.id === active) - Number(a.id === active));
    },
    location(place) { nav.record(place); },
    files(id, changes) {
      if (!roots().some(r => r.id === id)) return;
      for (const c of changes) {
        if (c.kind === "deleted") nav.change(id, c.path);
        if (c.kind === "renamed" && c.oldPath) nav.change(id, c.path, c.oldPath);
      }
      if (changes.some(c => c.kind !== "modified")) {
        window.clearTimeout(invalidation);
        invalidation = window.setTimeout(nav.invalidate, 120);
      }
      if (!writing && query.value) schedule(300, true);
    },
  });
  schedule();
  return {
    open(replace = false) {
      if (disposed) return;
      if (context.projectPath() !== project) refresh();
      if (writing) return;
      mode(replace);
      query.focus();
      query.select();
    },
    refresh,
    dispose() {
      disposed = true;
      cancel();
      window.clearTimeout(invalidation);
      listeners.abort();
      panel.remove();
      list.replaceChildren();
      groups = [];
      dirty.clear();
    },
  };
}
