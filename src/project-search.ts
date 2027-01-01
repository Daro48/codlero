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
        <button type="button" data-all>Alle ersetzen …</button>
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
  const listeners = new AbortController();
  let project = context.projectPath(),
    active: Scope | null = null,
    timer = 0,
    generation = 0;
  let groups: Group[] = [],
    pending: Group[] = [];
  let count = 0,
    searching = false,
    writing = false,
    disposed = false,
    ready = false;
  const dirty = new Set<string>();
  const valid = (scope: Scope) =>
    !disposed && current(active, scope, context.projectPath());
  const pressed = (b: HTMLButtonElement) =>
    b.getAttribute("aria-pressed") === "true";

  function controls() {
    stop.hidden = !searching;
    submit.hidden = searching;
    all.disabled = !ready || !count || writing || !review.hidden;
    for (const input of form.querySelectorAll("input,button:not([data-all])")) {
      input.toggleAttribute("disabled", writing);
    }
    confirm.disabled = back.disabled = writing;
    panel.setAttribute("aria-busy", String(searching || writing));
  }

  function cancel() {
    window.clearTimeout(timer);
    generation++;
    const previous = active;
    active = null;
    if (previous)
      void invoke("project_search_cancel", { ...previous }).catch(() => {});
    searching = ready = false;
    pending = [];
    review.hidden = true;
    controls();
  }

  function render(group: Group, preview = false) {
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent =
      group.path +
      " (" +
      group.matches.length +
      ")" +
      (dirty.has(group.path) ? " · ungespeichert" : "");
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
        link.onclick = () =>
          window.dispatchEvent(
            new CustomEvent("codlero:open-file", {
              detail: {
                projectPath: project,
                path: group.path,
                line: hit.line,
                column: hit.column,
              },
            }),
          );
        row.append(link);
        if (preview) {
          const after = document.createElement("ins");
          after.textContent = hit.replacement || "⟨löschen⟩";
          code.insertBefore(after, mark.nextSibling);
        } else if (!replaceRow.hidden) {
          const single = document.createElement("button");
          if (sharedIcons) single.append(sharedIcons.icon("replace"));
          else single.textContent = "↦";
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
    if (disposed || !project || !query.value) {
      status.textContent = project
        ? "Suchbegriff eingeben"
        : "Kein Projekt geöffnet";
      return;
    }
    status.textContent = "Suche läuft …";
    searching = true;
    controls();
    timer = window.setTimeout(start, delay);
  }

  function start() {
    if (disposed || project !== context.projectPath()) return;
    const scope = { projectPath: project, requestId: crypto.randomUUID() };
    active = scope;
    const onEvent = new Channel<Update>();
    onEvent.onmessage = (event) => {
      if (!valid(scope) || !current(scope, event, project) || !searching)
        return;
      for (const file of event.files) {
        groups.push(file);
        count += file.matches.length;
        render(file);
      }
      searching = event.kind === "results";
      ready = event.kind === "done" || event.kind === "limited";
      status.textContent =
        event.message ||
        (event.kind === "cancelled"
          ? "Suche abgebrochen"
          : (searching ? "Suche läuft · " : "") +
            count +
            " Treffer in " +
            groups.length +
            (groups.length === 1 ? " Datei" : " Dateien") +
            (event.kind === "limited"
              ? " · Trefferlimit erreicht, nur angezeigte Treffer ersetzbar"
              : "") +
            (event.skipped
              ? " · " +
                event.skipped +
                " übersprungen (Größe, Format oder Zugriff)"
              : ""));
      controls();
    };
    const request = {
      ...scope,
      query: query.value,
      regex: pressed(regex),
      caseSensitive: pressed(sensitive),
      wholeWord: pressed(word),
      include: patterns(include.value),
      exclude: patterns(exclude.value),
    };
    void invoke("project_search_start", { request, onEvent }).catch((e) => {
      if (valid(scope)) {
        cancel();
        status.textContent = "Suche fehlgeschlagen · " + String(e);
      }
    });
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

  async function prepare(files: Group[]) {
    const scope = active;
    if (!scope || !valid(scope) || !ready || writing) {
      note.textContent = "Bitte zuerst die Suche abschließen.";
      return;
    }
    const token = ++generation;
    note.textContent = "Änderungen werden geprüft …";
    try {
      const report = await replace(scope, files, true);
      if (!valid(scope) || token !== generation) return;
      pending = report.files;
      note.textContent = report.errors.join("\n");
      if (!pending.length) return;
      list.replaceChildren();
      for (const file of pending) render(file, true);
      const total = pending.reduce((n, f) => n + f.matches.length, 0);
      confirm.textContent = total + " Treffer jetzt ersetzen";
      review.hidden = false;
      status.textContent =
        "Vorschau · " +
        pending.length +
        " Dateien · offene Dateien werden ausgelassen";
      controls();
      back.focus();
    } catch (e) {
      if (valid(scope) && token === generation) note.textContent = String(e);
    }
  }

  async function apply() {
    const scope = active;
    if (writing || !scope || !valid(scope) || !pending.length) return;
    writing = true;
    controls();
    const issues: string[] = [];
    let changed = 0;
    try {
      const api = await import("./editor-api.ts");
      const monaco = await api.getMonaco();
      for (const file of pending) {
        if (!valid(scope)) break;
        const models = monaco.editor.getModels();
        const focused = api.getActiveEditor()?.getModel();
        const names = [...models, focused]
          .filter((m) => m?.uri.scheme === "file")
          .map((m) => m!.uri.fsPath);
        if (
          dirty.has(file.path) ||
          !safeToWrite(window, project, file.path, names)
        ) {
          issues.push(
            file.path +
              " · geöffnet, ungespeichert oder Editorstatus unbekannt",
          );
          continue;
        }
        const report = await replace(scope, [file], false);
        issues.push(...report.errors);
        for (const path of report.changed) {
          changed++;
          window.dispatchEvent(
            new CustomEvent("codlero:file-changed", {
              detail: {
                projectPath: scope.projectPath,
                path,
                kind: "modified",
              },
            }),
          );
        }
      }
    } catch (e) {
      issues.push("Vorgang gestoppt · " + String(e));
    } finally {
      writing = false;
      if (valid(scope)) {
        note.textContent = [changed + " Dateien gespeichert", ...issues].join(
          "\n",
        );
        schedule(0, true);
      } else if (!disposed) controls();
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
  all.onclick = () => void prepare(groups);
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
        if (!d || d.projectPath !== project) return;
        if (name === "codlero:editor-active") {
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
      dirty.clear();
      replacement.value = "";
      schedule(0);
    } else if (!writing && !searching) schedule(0);
  }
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
      listeners.abort();
      panel.remove();
      list.replaceChildren();
      groups = [];
      dirty.clear();
    },
  };
}
