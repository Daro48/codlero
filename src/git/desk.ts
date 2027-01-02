import { control, type Mutation } from "./control.ts";
import { authors, cleanEditors, groups, paired } from "./model.ts";
import "./desk.css";

type Root = { id: string; path: string; name: string };
type Workspace = { version: 1; roots: Root[]; activeRootId: string | null };
function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function patch(diff: string) {
  const view = el("section");
  const mode = el("button", "Nebeneinander");
  const grid = el("pre");
  let split = false;
  function paint() {
    grid.replaceChildren();
    grid.classList.toggle("split", split);
    const lines = diff.split("\n");
    if (lines.length > 20000) {
      grid.textContent = diff;
      mode.hidden = true;
      return;
    }
    for (const row of split ? paired(lines) : lines.map(line => [line])) {
      for (const line of row) {
        const cell = el("span", line || " ");
        cell.className = line.startsWith("+") ? "plus" : line.startsWith("-") ? "minus" : "";
        grid.append(cell);
      }
    }
  }
  mode.onclick = () => {
    split = !split;
    mode.textContent = split ? "Inline" : "Nebeneinander";
    paint();
  };
  paint();
  view.append(mode, grid);
  return view;
}

export function desk(context: { projectPath(): string; projectBusy(): boolean }, refresh: () => void) {
  let workspace: Workspace | undefined;
  let root: Root | undefined;
  let path = "";
  let running = false;
  const dialog = el("dialog");
  dialog.className = "git-desk";
  const bar = el("header");
  const error = el("p");
  error.role = "alert";
  const body = el("article");
  dialog.append(bar, error, body);
  document.body.append(dialog);
  dialog.oncancel = event => { if (running) event.preventDefault(); };
  window.addEventListener("codlero:workspace-changed", event => {
    const next = (event as CustomEvent<Workspace>).detail;
    workspace = next?.version === 1 ? next : undefined;
  });
  const locate = () => workspace?.roots.find(r => r.path === path && r.id === workspace?.activeRootId)
    ?? workspace?.roots.find(r => r.path === path);

  async function run(action: () => Promise<void> | void) {
    if (running) return;
    running = true;
    error.textContent = "";
    dialog.setAttribute("aria-busy", "true");
    try { await action(); }
    catch (e) { error.textContent = String(e); }
    finally {
      running = false;
      dialog.removeAttribute("aria-busy");
    }
  }
  function button(label: string, action: () => Promise<void> | void) {
    const b = el("button", label);
    b.type = "button";
    b.onclick = () => void run(action);
    return b;
  }
  function page(title: string, ...content: HTMLElement[]) {
    body.replaceChildren(el("h3", title), ...content);
    body.scrollTop = 0;
  }
  function openFile(file: string, line = 1) {
    if (!root || locate()?.id !== root.id || path !== context.projectPath()) throw Error("Workspace nicht verfügbar.");
    window.dispatchEvent(new CustomEvent("codlero:open-location", {
      detail: { rootId: root.id, path: file, line, column: 1 },
    }));
    dialog.close();
  }
  async function review(req: Mutation, title: string, done?: () => void) {
    const preview = await control(path, req);
    if (!preview.token || (req.op === "commit" && !preview.diff))
      throw Error("Unvollständige Git-Vorschau.");
    if (req.op === "switch" || req.op === "resolve") {
      const changes = preview.changes;
      if (!Array.isArray(changes) || changes.some(c => !c.path) ||
          (req.op === "resolve" && (!changes.some(c => c.path === req.path) ||
            preview.sides?.length !== 3 || typeof preview.work !== "string")))
        throw Error("Betroffene Dateien unbekannt. Vorgang blockiert.");
    }
    const content: HTMLElement[] = [];
    if ("path" in req) content.push(el("pre", JSON.stringify(req.path)));
    if (req.op === "commit") content.push(el("pre", req.text));
    if (preview.diff) content.push(patch(preview.diff));
    if (preview.oid) content.push(el("p", "Datei vollständig aufnehmen · " + preview.oid));
    if (preview.target) content.push(el("pre", preview.target + "\n" +
      preview.changes?.map(c => c.kind + " " + JSON.stringify(c.path)).join("\n")));
    const result = el("textarea");
    if (preview.sides) {
      const panes = el("div");
      panes.className = "sides";
      const work = preview.work ?? "";
      result.value = work;
      result.setAttribute("aria-label", "Ergebnis");
      preview.sides.forEach((side, i) => {
        const section = el("section");
        const label = ["Base", "Ours", "Theirs"][i];
        section.append(el("strong", label), el("pre", side ?? "Nicht vorhanden"));
        if (side !== null) section.append(button(label + " übernehmen", () => { result.value = side; }));
        panes.append(section);
      });
      content.push(panes, el("strong", "Ergebnis"), result,
        button("Arbeitsfassung wiederherstellen", () => { result.value = work; }));
    }
    const confirm = button(title + " bestätigen", async () => {
      if (path !== context.projectPath() || context.projectBusy() || locate()?.id !== root?.id)
        throw Error("Projekt gewechselt oder beschäftigt. Bitte neu öffnen.");
      const changes = preview.changes;
      if (changes && (!root || !cleanEditors(root.id, changes.map(c => c.path))))
        throw Error("Ungespeicherte Dateien oder unbekannter Editorstatus. Vorgang blockiert.");
      const text = preview.work?.includes("\r\n") ? result.value.replaceAll("\n", "\r\n") : result.value;
      try {
        await control(path, { ...req, ...(req.op === "resolve" ? { text } : {}), confirmed: preview.token });
      } finally {
        // Auch nach einem Fehler beim Staging kann die Konfliktdatei bereits geschrieben sein.
        if (changes && root) window.dispatchEvent(new CustomEvent("codlero:files-changed", {
          detail: { rootId: root.id, changes },
        }));
      }
      done?.();
      refresh();
      page("Gespeichert");
      await status();
    });
    confirm.className = "primary";
    page(title, ...content, confirm);
  }
  async function status() {
    const state = await control(path, { op: "status" });
    page(state.head.join(" · ").replace(/# branch\.(head|oid) /g, ""));
    const file = el("input");
    file.placeholder = "Relativer Pfad für Blame";
    async function blame(p: string) {
      const raw = await control(path, { op: "blame", path: p });
      if (raw.includes("\0")) throw Error("Binärdatei");
      page("Blame · " + p);
      authors(raw).forEach((line, i) => body.append(button(line, () => openFile(p, i + 1)), el("br")));
    }
    body.append(file, button("Blame", () => blame(file.value)));
    for (const [label, rows] of Object.entries(groups(state.rows))) {
      body.append(el("h4", label + " · " + rows.length));
      for (const row of rows) {
        const p = row.path;
        const line = el("div");
        const cached = label === "Index";
        line.append(el("code", row.code + " " + (row.old ? JSON.stringify(row.old) + " → " : "") + JSON.stringify(p)));
        if (label === "Konflikte") {
          line.append(button("Konflikt lösen", () => review({ op: "resolve", path: p }, "Arbeitsdatei überschreiben und Ergebnis stagen")));
        } else {
          line.append(button("Diff", async () => {
            const data = cached ? await control(path, { op: "index", path: p }) : await control(path, { op: "work", path: p });
            page(p, patch(data.diff));
          }), button(cached ? "Unstage" : "Stage", () => review({ op: cached ? "unstage" : "stage", path: p },
            cached ? "Indexfassung entfernen, Arbeitsdatei behalten" : "Indexfassung durch Arbeitsstand ersetzen")));
        }
        line.append(button("Öffnen", () => openFile(p)), button("Blame", () => blame(p)));
        body.append(line);
      }
    }
  }
  async function branches() {
    const names = await control(path, { op: "branches" });
    const name = el("input");
    name.placeholder = "Neuer Branch";
    page("Lokale Branches", name, button("Erstellen", () => review({ op: "create", name: name.value }, "Branch erstellen · " + name.value)));
    for (const branch of names.split("\n").filter(Boolean)) {
      body.append(el("p", branch), button("Wechseln", () => review({ op: "switch", name: branch }, "Arbeitsbaum auf " + branch + " umstellen")));
    }
  }
  async function history(offset = 0) {
    const fields = (await control(path, { op: "history", offset })).split("\0");
    page("Verlauf ab " + (offset + 1));
    for (let i = 0; i + 3 < fields.length; i += 4)
      body.append(el("p", fields.slice(i, i + 4).join(" · ")));
    if (offset) body.append(button("Neuer", () => history(offset - 30)));
    if (fields.length >= 120) body.append(button("Älter", () => history(offset + 30)));
  }
  return (message?: string, done?: () => void) => {
    if (running) return;
    path = context.projectPath();
    window.dispatchEvent(new CustomEvent("codlero:workspace-request"));
    root = locate();
    bar.replaceChildren(button("Status", status), button("Branches", branches), button("Verlauf", () => history()),
      el("code", path), button("Schließen", () => dialog.close()));
    body.replaceChildren();
    dialog.showModal();
    void run(message === undefined ? status : () => review({ op: "commit", text: message }, "Nur den angezeigten Index committen", done));
  };
}
