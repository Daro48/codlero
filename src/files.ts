/// <reference types="vite/client" />
import { invoke } from "@tauri-apps/api/core";
import { rootFor, isOpen } from "./workspace/bridge.ts";
import { planImports } from "./workspace/imports.ts";
import { workspace } from "./workspace/workspace.ts";
import { affected, canMove, child, inside, remap, selection, snapshot, topLevel, validName, type Change } from "./explorer-model.ts";
import "./files.css";
import { fileIcon, panelIcon, uiIcon } from "./explorer-icons";
import {
  type DirEntry,
  type Row,
  parentOf,
  coalesce,
  isHeavy,
  keepActive,
  keyAction,
  visibleRows,
} from "./files-tree.ts";
import { button, make } from "./view.ts";

/** Zeichnungen auf einer Fläche von 16 x 16. */
const ICONS = {
  addFile: "M8 14H3V2h6l4 4v2M9 2v4h4M9 12h6m-3-3v6",
  addFolder: "M7 13H2V3h5l2 2h5v3M9 12h6m-3-3v6",
  arrow: "m6 4 4 4-4 4",
  folder:
    "M2 12V4.5A1.5 1.5 0 0 1 3.5 3H6l1.7 2h4.8A1.5 1.5 0 0 1 14 6.5V12a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12Z",
  folderOpen:
    "M2.2 12.6V4.5A1.5 1.5 0 0 1 3.7 3H6l1.7 2h3.6a1.5 1.5 0 0 1 1.5 1.5v.9M2.2 12.6l1.5-4.3a1.3 1.3 0 0 1 1.2-.9h8.7a.9.9 0 0 1 .85 1.2l-1.4 4a1.3 1.3 0 0 1-1.2.9H3a.85.85 0 0 1-.8-.9Z",
  file: "M9 2H4.5A1.5 1.5 0 0 0 3 3.5v9A1.5 1.5 0 0 0 4.5 14h7a1.5 1.5 0 0 0 1.5-1.5V6L9 2Zm0 0v4h4",
  collapse: "m5 2.5 3 3 3-3M5 13.5l3-3 3 3M3 8h10",
  reload: "M13 8a5 5 0 1 1-1.5-3.6L13 5.8M13 2.6v3.2H9.8",
  close: "m4.5 4.5 7 7M11.5 4.5l-7 7",
};
type IconName = keyof typeof ICONS;

const iconNames: Partial<Record<IconName,string>> = {
  addFile:"file-plus", addFolder:"folder-plus", arrow:"chevron-right", folder:"folder",
  folderOpen:"folder-open", file:"file", reload:"refresh", close:"close",
};

function icon(name: IconName): SVGSVGElement {
  const key = iconNames[name];
  const shared = key && panelIcon(key);
  const svg = shared || document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.classList.add("files-icon");
  svg.setAttribute("aria-hidden", "true");
  svg.dataset.icon = name;
  if (!shared) {
    svg.setAttribute("viewBox", "0 0 16 16");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", ICONS[name]);
    svg.append(path);
  }
  return svg;
}

function setIcon(svg: Element, name: IconName) {
  if (svg.getAttribute("data-icon") !== name) svg.replaceWith(icon(name));
}

function iconButton(name: IconName, label: string, onClick: () => void, tip = label): HTMLButtonElement {
  const node = button("", "quiet files-button", onClick);
  node.title = tip;
  node.setAttribute("aria-label", label);
  node.append(icon(name));
  return node;
}

/** Ein leerer Zustand mit Symbol, Titel und Hinweis. */
function emptyState(name: IconName, titleText = "", noteText = "") {
  const title = make("strong", "", titleText);
  const note = make("p", "", noteText);
  const node = make("div", "files-empty");
  node.append(icon(name), title, note);
  return { node, title, note };
}

export function createFilesPanel(
  root: HTMLElement,
  context: { projectPath: () => string },
): { refresh(): void; toggle(): void; dispose(): void } {
  const collapse = iconButton("collapse", "Alle zuklappen", () => collapseAll(), "Alle Ordner zuklappen");
  const reload = iconButton("reload", "Neu laden", () => refresh());
  const close = iconButton("close", "Dateien schließen", () => toggle());
  const head = make("div", "files-head");
  const addFile = iconButton("addFile", "Neue Datei", () => edit("create_file", targetFolder()));
  const addFolder = iconButton("addFolder", "Neuer Ordner", () => edit("create_dir", targetFolder()));
  head.append(make("strong", "", "Dateien"), addFile, addFolder, collapse, reload, close);

  const treeNote = make("p", "hint files-note");
  treeNote.setAttribute("role", "status");
  const tree = make("div", "files-tree");
  tree.setAttribute("role", "tree");
  tree.setAttribute("aria-multiselectable", "true");
  tree.setAttribute("aria-label", "Ordnerstruktur");
  const side = make("div", "files-side");
  side.append(treeNote, tree);

  const noProject = emptyState(
    "folder",
    "Noch kein Projekt geöffnet",
    "Wähle zuerst einen Projektordner, dann siehst du hier seine Dateien.",
  ).node;
  const panel = make("div", "files-panel");
  panel.append(head, noProject, side);
  const notice = make("div", "files-notice");
  notice.setAttribute("role", "alert");
  head.after(notice);
  const menu = make("div", "files-menu");
  menu.setAttribute("popover", "auto");
  panel.append(menu);
  root.replaceChildren(panel);

  let project = "";
  let folders = new Map<string, DirEntry[]>();
  let folderErrors = new Map<string, string>();
  let expanded = new Set<string>();
  let nodes = new Map<string, HTMLElement>();
  /** Die Zeile, auf der die Tastatur steht. */
  let active = "";
  const states = new Map<string, Omit<ReturnType<typeof snapshot>, "openPath">>();
  let selected = new Set<string>();
  let anchor = "";
  let restoreTop: number | undefined;
  let hiddenTop = 0;
  let editing: HTMLInputElement | undefined;
  let dialog: HTMLDialogElement | undefined;
  let dragging: string[] = [];
  let busy = false;
  let opener: Element | null = null;

  // --- Ordnerbaum ---

  function folderNote({ path, isDir, expanded: open }: Row): string {
    if (!isDir || !open) return "";
    const known = folders.get(path);
    return folderErrors.get(path) ?? (known ? (known.length ? "" : "leer") : "lädt …");
  }

  function buildRow(path: string): HTMLElement {
    const node = make("div");
    node.dataset.path = path;
    node.tabIndex = -1;
    node.draggable = true;
    node.setAttribute("role", "treeitem");
    const more = button("", "quiet files-more", () => {
      const rect = more.getBoundingClientRect();
      showMenu(path,rect.left,rect.bottom);
    });
    more.tabIndex = -1;
    more.title = "Aktionen für " + path;
    more.setAttribute("aria-label",more.title);
    more.append(uiIcon("more-horizontal"));
    more.addEventListener("click", event => event.stopPropagation());
    more.ondblclick = event => event.stopPropagation();
    node.append(icon("arrow"), fileIcon(path), make("span", "files-name"), make("span", "files-hint"), more);
    return node;
  }

  const rendered = new WeakMap<HTMLElement, string>();
  function renderRow(node: HTMLElement, row: Row) {
    const note = folderNote(row);
    const tab = row.path === active ? 0 : -1;
    const marked = String(selected.has(row.path));
    if (node.tabIndex !== tab) node.tabIndex = tab;
    if (node.getAttribute("aria-selected") !== marked) node.setAttribute("aria-selected", marked);
    // Der Pfad eines Knotens bleibt fest. Auswahl und Tabindex ändern sich auch ohne drawTree.
    const key = [row.isDir, row.expanded, row.position, row.siblings, folderErrors.has(row.path), note].join("|");
    if (rendered.get(node) === key) return;
    rendered.set(node, key);
    node.className = isHeavy(row) ? "files-row files-heavy" : "files-row";
    node.title = note ? `${row.path}: ${note}` : row.path;
    node.style.setProperty("--files-level", String(row.level));
    node.setAttribute("aria-level", String(row.level));
    node.setAttribute("aria-posinset", String(row.position));
    node.setAttribute("aria-setsize", String(row.siblings));
    if (row.isDir) {
      node.setAttribute("aria-expanded", String(row.expanded));
    } else {
      node.removeAttribute("aria-expanded");
    }
    const [, symbol, name, hint] = node.children;
    if (row.isDir) setIcon(symbol, row.expanded ? "folderOpen" : "folder");
    else if (symbol.hasAttribute("data-icon")) symbol.replaceWith(fileIcon(row.name));
    if (name.textContent !== row.name) name.textContent = row.name;
    if (hint.textContent !== note) hint.textContent = note;
    hint.classList.toggle("error", folderErrors.has(row.path));
  }

  /** Gleicht die Zeilen ab, statt sie neu zu bauen. So bleiben Fokus und Scrollposition erhalten. */
  function drawTree() {
    if (editing || restoreTop !== undefined || dirty.size) return;
    const rows = visibleRows(folders, expanded);
    const hadFocus = tree.contains(document.activeElement);
    const scrollTop = side.scrollTop;
    active = keepActive(rows, active);

    const visible = new Set(rows.map(({ path }) => path));
    for (const path of selected) if (!visible.has(path)) selected.delete(path);
    for (const [path, node] of nodes) {
      if (visible.has(path)) continue;
      node.remove();
      nodes.delete(path);
    }
    let next = tree.firstElementChild;
    for (const row of rows) {
      let node = nodes.get(row.path);
      if (!node) {
        node = buildRow(row.path);
        nodes.set(row.path, node);
      }
      renderRow(node, row);
      if (node === next) next = next.nextElementSibling;
      else tree.insertBefore(node, next);
    }
    tree.tabIndex = rows.length ? -1 : 0;
    if (hadFocus) (nodes.get(active) ?? tree).focus({ preventScroll: true });

    const error = folderErrors.get("");
    treeNote.textContent = error ?? (rows.length ? "" : folders.has("") ? "Der Ordner ist leer." : "Wird geladen …");
    treeNote.classList.toggle("error", Boolean(error));
    treeNote.hidden = !treeNote.textContent;
    side.scrollTop = scrollTop;
  }

  function setActive(path: string) {
    const before = nodes.get(active);
    if (before) before.tabIndex = -1;
    active = path;
    const node = nodes.get(path);
    if (node) node.tabIndex = 0;
  }

  function setExpanded(path: string, open: boolean) {
    if (open) expanded.add(path);
    else expanded.delete(path);
    ws.save(project, expanded);
    drawTree();
    if (open) void update([path, ...[...expanded].filter(p => p.startsWith(path + "/"))]);
  }

  function collapseAll() {
    expanded.clear();
    ws.save(project, expanded);
    drawTree();
  }

  function openFile(path: string) {
    if (!project || project !== context.projectPath()) return;
    window.dispatchEvent(new CustomEvent("codlero:open-file", { detail: { projectPath: project, path } }));
  }

  // --- Laden ---

  async function loadFolder(path: string) {
    const token = Symbol();
    requests.set(path, token);
    const from = project;
    const target = folders;
    let entries: DirEntry[] | undefined;
    let error = "";
    try {
      entries = await invoke<DirEntry[]>("list_dir", { projectPath: from, path });
    } catch (err) {
      error = String(err);
    }
    if (target !== folders || requests.get(path) !== token) return;
    requests.delete(path);
    if (from !== context.projectPath()) return;
    if (entries) {
      folders.set(path, entries);
      folderErrors.delete(path);
    } else {
      folders.delete(path);
      folderErrors.set(path, error);
    }
  }

  const requests = new Map<string, symbol>();
  async function update(paths: Iterable<string>) {
    const target = folders;
    const pending = new Set([...paths, ...dirty]);
    dirty.clear();
    await Promise.all([...pending].map(loadFolder));
    // Nach einem Verschieben dürfen alte Zeilen die umgebogene Auswahl nicht verwerfen.
    if (target !== folders || project !== context.projectPath() || root.hidden || dirty.size || requests.size) return;
    const top = restoreTop;
    restoreTop = undefined;
    drawTree();
    if (top !== undefined) side.scrollTop = top;
  }

  const load = coalesce(async () => {
    if (root.hidden || !project) return;
    await update(["", ...expanded]);
  });

  function reset(projectPath: string) {
    editing?.blur();
    dialog?.close();
    menu.hidePopover();
    notice.replaceChildren();
    dragging = [];
    clearTimeout(changeTimer);
    changeTimer = 0;
    dirty.clear();
    requests.clear();
    const top = restoreTop ?? (root.hidden ? hiddenTop : side.scrollTop);
    if (project) states.set(project, { expanded, selected, active, anchor, top });
    project = projectPath;
    folders = new Map();
    folderErrors = new Map();
    const state = states.get(project) ?? { ...snapshot(), expanded: new Set(ws.expanded(project)) };
    ({ expanded, selected, active, anchor } = state);
    restoreTop = project ? state.top : undefined;
    nodes = new Map();
    if (tree.contains(document.activeElement)) {
      tree.tabIndex = 0;
      tree.focus({ preventScroll: true });
    }
    tree.replaceChildren();
    drawTree();
    noProject.hidden = Boolean(project);
    side.hidden = collapse.disabled = reload.disabled = addFile.disabled = addFolder.disabled = !project;
    treeNote.textContent = "Wird geladen …";
    treeNote.hidden = false;

  }

  function refresh() {
    const projectPath = context.projectPath();
    if (projectPath !== project) reset(projectPath);
    ws.render();
    void load();
  }

  function toggle() {
    const hadFocus = root.contains(document.activeElement);
    if (!root.hidden) {
      hiddenTop = side.scrollTop;
      menu.hidePopover();
      editing?.blur();
      dialog?.close();
    }
    root.hidden = !root.hidden;
    if (!root.hidden) {
      opener = document.activeElement;
      if (restoreTop === undefined) side.scrollTop = hiddenTop;
      refresh();
    } else if (hadFocus && opener instanceof HTMLElement) {
      opener.focus();
    }
  }

  // --- Bedienung ---

  const rowOf = (event: Event) =>
    (event.target as Element).closest<HTMLElement>("[role=treeitem]")?.dataset.path;

  function report(message: string) {
    notice.replaceChildren(make("span", "", message), iconButton("close", "Hinweis schließen", () => notice.replaceChildren()));
  }

  const dirty = new Set<string>();
  let changeTimer = 0;
  const ws = workspace(context, head, refresh, changed, report);

  function changed(change: Change) {
    const map = (path: string) => remap(path, change);
    if (change.kind === "deleted" || change.kind === "moved") {
      active = map(active) || parentOf(change.path);
      anchor = map(anchor);
      selected = new Set([...selected].map(map).filter(Boolean));
      expanded = new Set([...expanded].map(map).filter(Boolean));
      ws.save(project, expanded);
      for (const dir of expanded) if (inside(dir, change.path)) dirty.add(dir);
    }
    for (const dir of affected(change)) if (!dir || expanded.has(dir)) dirty.add(dir);
    if (!change.path) for (const dir of expanded) dirty.add(dir);
    for (const dir of dirty) requests.delete(dir);
    if (root.hidden) {
      dirty.clear();
      return;
    }
    if (!dirty.size || changeTimer) return;
    changeTimer = window.setTimeout(() => {
      changeTimer = 0;
      if (dirty.size && !root.hidden) void update(dirty);
      dirty.clear();
    }, 90);
  }

  const isDir = (path: string) => nodes.get(path)?.hasAttribute("aria-expanded");
  const destination = (path: string) => isDir(path) ? path : parentOf(path);
  const targetFolder = () => selected.has(active) ? destination(active) : "";
  const focusTree = () => (nodes.get(active) ?? tree).focus({ preventScroll: true });

  function select(path: string, ctrl = false, shift = false) {
    const before = selected;
    const order = shift ? visibleRows(folders, expanded).map(row => row.path) : [];
    if (!shift) anchor = path;
    else if (!nodes.has(anchor)) anchor = active;
    selected = selection(order, selected, anchor, path, ctrl, shift);
    for (const p of new Set([...before, ...selected])) nodes.get(p)?.setAttribute("aria-selected", String(selected.has(p)));
    setActive(path);
  }

  function ensureClean(projectPath: string, paths: string[]) {
    let dirty: string[] | undefined;
    const respond = (result: string[]) => {
      if (!Array.isArray(result) || !result.every(p => typeof p === "string")) {
        throw Error("Ungültiger Editorstatus.");
      }
      dirty = [...(dirty ?? []), ...result];
    };
    // Eine Einzeldateiabfrage kann offene Unterpfade eines Ordners nicht ausschließen.
    const folder = folders.get(parentOf(paths[0]))?.find(entry => entry.path === paths[0])?.isDir;
    if (folder) {
      window.dispatchEvent(new CustomEvent("codlero:editor-dirty", { detail: {projectPath, paths, respond} }));
    } else {
      window.dispatchEvent(new CustomEvent("codlero:dirty-query", { detail: {
        rootId: rootFor(projectPath).id, paths, respond
      }}));
    }
    if (!dirty) throw Error("Editorstatus unbekannt. Bitte offene Dateien prüfen.");
    if (dirty.length) throw Error("Zuerst Änderungen sichern: " + dirty.join(", "));
  }

  function preview(message: string, canApply: boolean) {
    return new Promise<string>(resolve => {
      const box = make("dialog", "files-dialog");
      dialog = box;
      const details = make("pre", "", message);
      details.style.cssText = "max-height:45vh;overflow:auto;white-space:pre-wrap";
      box.append(make("strong", "", "Importpfade prüfen"), details,
        button("Abbrechen", "quiet", () => box.close()),
        button("Nur verschieben", "quiet", () => box.close("move")));
      if (canApply) box.append(button("Verschieben und anpassen", "", () => box.close("apply")));
      box.onclose = () => {
        if (dialog === box) dialog = undefined;
        box.remove();
        resolve(box.returnValue);
      };
      panel.append(box);
      box.showModal();
    });
  }

  type Operation = "create_file" | "create_dir" | "move_entry" | "delete_entry" | "reveal_entry";
  async function run(command: Operation, paths: string[], target?: string, rename = false) {
    if (busy || !project || project !== context.projectPath()) return;
    const source = folders;
    const projectPath = project;
    const errors: string[] = [];
    const touched = new Set<string>();
    const successes: string[] = [];
    busy = true;
    try {
      for (const path of paths) {
        if (source !== folders || projectPath !== context.projectPath()) return;
        try {
          const newPath = target === undefined ? undefined : rename ? target : child(target, path.split("/").at(-1)!);
          if (newPath !== undefined && !rename && !canMove(path, target!)) throw Error("Ungültiger Zielordner.");
          const output = newPath ?? path;
          if (newPath !== undefined || command.startsWith("create")) {
            const exists = folders.get(parentOf(output))?.some(e => e.path.toLowerCase() === output.toLowerCase());
            if (exists || successes.some(p => p.toLowerCase() === output.toLowerCase()))
              throw Error("Ziel existiert bereits: " + output);
          }
          let edits: Awaited<ReturnType<typeof planImports>> = [];
          if (newPath) {
            let warning = "";
            try {
              edits = await planImports(path, newPath,
                dir => invoke("list_dir", {projectPath, path:dir}),
                file => invoke("read_file", {projectPath, path:file}));
            } catch (error) { warning = "Importprüfung unvollständig. " + error; }
            if (source !== folders || projectPath !== context.projectPath()) return;
            if (warning || edits.length) {
              const choice = await preview(warning || edits.map(e => [e.path,...e.preview].join("\n")).join("\n\n"), !!edits.length);
              if (!choice) return;
              if (choice !== "apply") edits = [];
            }
          }
          if (source !== folders || projectPath !== context.projectPath()) return;
          if (newPath || command === "delete_entry") ensureClean(projectPath, newPath ? [path,newPath] : [path]);
          if (newPath && isOpen(projectPath,newPath) !== false) throw Error("Ziel im Editor geöffnet oder Editorstatus unbekannt.");
          await invoke(command, { projectPath, path, ...(newPath === undefined ? {} : { newPath }) });
          for (const edit of edits) {
            try {
              if (source !== folders || projectPath !== context.projectPath()) throw Error("Projekt gewechselt");
              ensureClean(projectPath, [edit.path]);
              if (isOpen(projectPath,edit.path) !== false) throw Error("Datei im Editor geöffnet");
              await invoke("write_file", {projectPath, path:edit.path, text:edit.text, expectedRevision:edit.expectedRevision});
            } catch (error) { errors.push(edit.path + " – verschoben, Import nicht angepasst: " + error); }
          }
          if (source !== folders) return;
          if (command === "reveal_entry") continue;
          touched.add(parentOf(path));
          if (command !== "delete_entry") {
            successes.push(output);
            touched.add(parentOf(output));
          }
          if (newPath || command === "delete_entry")
            changed({ projectPath, path: output, oldPath: path, kind: newPath ? "moved" : "deleted" });
        } catch (error) {
          errors.push(path + " – " + String(error));
        }
      }
      if (source !== folders) return;
      if (errors.length) report("Aktion fehlgeschlagen\n" + errors.join("\n"));
      if (successes.length) {
        selected = new Set(successes);
        active = anchor = successes[0];
        for (let dir = parentOf(active); dir; dir = parentOf(dir)) {
          expanded.add(dir);
          touched.add(dir);
        }
      }
      ws.save(project, expanded);
      if (touched.size && !root.hidden) {
        await update(touched);
        if (source === folders && successes.length && tree.contains(document.activeElement))
          nodes.get(active)?.scrollIntoView({ block: "nearest" });
      }
    } finally {
      busy = false;
    }
  }

  function edit(command: "create_file" | "create_dir" | "move_entry", path: string) {
    if (busy || editing) return;
    const rename = command === "move_entry";
    const row = nodes.get(path);
    const input = make("input", "files-edit");
    editing = input;
    input.placeholder = rename ? "Neuer Name" : command === "create_file" ? "Dateiname" : "Ordnername";
    input.setAttribute("aria-label", input.placeholder);
    input.value = rename ? path.split("/").at(-1)! : "";
    input.spellcheck = false;
    if (rename && row) row.append(input);
    else if (row) row.after(input);
    else tree.prepend(input);
    input.addEventListener("blur", () => {
      editing = undefined;
      input.remove();
      drawTree();
    }, { once: true });
    input.onkeydown = event => {
      event.stopPropagation();
      if (event.isComposing || !["Enter", "Escape"].includes(event.key)) return;
      event.preventDefault();
      const name = input.value;
      if (event.key === "Enter" && !validName(name)) {
        input.setCustomValidity("Bitte einen gültigen Windows-Namen ohne Pfad eingeben.");
        input.reportValidity();
        return;
      }
      input.blur();
      focusTree();
      if (event.key === "Escape") return;
      const output = child(rename ? parentOf(path) : path, name);
      if (!rename || output !== path) void run(command, [rename ? path : output], rename ? output : undefined, rename);
    };
    input.oninput = () => input.setCustomValidity("");
    input.focus();
    input.setSelectionRange(0, !isDir(path) && input.value.lastIndexOf(".") > 0 ? input.value.lastIndexOf(".") : input.value.length);
  }

  function confirmAction(paths: string[], move: boolean) {
    if (!paths.length || busy) return;
    const box = make("dialog", "files-dialog");
    dialog = box;
    const title = move ? "Verschieben" : "Löschen";
    const field = make("input");
    field.placeholder = "Zielordner, leer für Projektstamm";
    field.setAttribute("aria-label", field.placeholder);
    field.oninput = () => field.setCustomValidity("");
    const submit = () => {
      if (move && paths.some(path => !canMove(path, field.value))) {
        field.setCustomValidity("Anderen gültigen Projektordner mit / angeben. Eigene Unterordner sind ausgeschlossen.");
        field.reportValidity();
        return;
      }
      box.close();
      focusTree();
      void run(move ? "move_entry" : "delete_entry", paths, move ? field.value : undefined);
    };
    box.append(make("strong", "", move ? "In welchen Ordner verschieben?" : "Einträge einschließlich aller Inhalte löschen?"),
      make("p", "", paths.join("\n")));
    if (move) box.append(field);
    box.append(button("Abbrechen", "quiet", () => box.close()), button(title, move ? "" : "danger", submit));
    box.onclose = () => { box.remove(); if (dialog === box) dialog = undefined; };
    box.onkeydown = event => {
      event.stopPropagation();
      if (event.target === field && event.key === "Enter" && !event.isComposing) submit();
    };
    panel.append(box);
    box.showModal();
  }

  function showMenu(path: string, x: number, y: number) {
    if (path && !selected.has(path)) select(path);
    if (path) setActive(path);
    const paths = path ? [...selected] : [];
    const dir = destination(path);
    menu.replaceChildren();
    function item(label: string, action: () => void) {
      const [title, shortcut] = label.split("  ·  ");
      const entry = button(title, "quiet", () => {
        menu.hidePopover();
        focusTree();
        action();
      });
      if (shortcut) entry.append(make("kbd", "", shortcut));
      if (shortcut === "Entf") entry.classList.add("danger");
      menu.append(entry);
    }
    item("Neue Datei", () => edit("create_file", dir));
    item("Neuer Ordner", () => edit("create_dir", dir));
    if (paths.length === 1) {
      if (!isDir(path)) item("Öffnen", () => openFile(path));
      item("Umbenennen  ·  F2", () => edit("move_entry", path));
    }
    if (paths.length) {
      item("Verschieben …", () => confirmAction(topLevel(new Set(paths)), true));
      item("Pfad kopieren", () => void navigator.clipboard.writeText(paths.join("\n"))
        .catch(error => report("Kopieren fehlgeschlagen. " + error)));
    }
    item("Im Windows Explorer anzeigen", () => void run("reveal_entry", paths.length ? paths : [""]));
    if (paths.length) item("Löschen  ·  Entf", () => confirmAction(topLevel(new Set(paths)), false));
    menu.showPopover();
    const scale = menu.getBoundingClientRect().width / menu.offsetWidth || 1;
    menu.style.left = Math.max(0, Math.min(x / scale, innerWidth / scale - menu.offsetWidth)) + "px";
    menu.style.top = Math.max(0, Math.min(y / scale, innerHeight / scale - menu.offsetHeight)) + "px";
    menu.querySelector("button")?.focus();
  }

  menu.onkeydown = event => {
    event.stopPropagation();
    if (event.key === "Escape") {
      menu.hidePopover();
      focusTree();
    } else if (["ArrowDown", "ArrowUp"].includes(event.key)) {
      event.preventDefault();
      const items = [...menu.querySelectorAll("button")];
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
    }
  };

  side.oncontextmenu = event => {
    if (editing) return;
    event.preventDefault();
    showMenu(rowOf(event) ?? "", event.clientX, event.clientY);
  };

  tree.ondragstart = event => {
    const path = rowOf(event);
    if (!path || editing || !event.dataTransfer) return event.preventDefault();
    if (!selected.has(path)) select(path);
    dragging = topLevel(selected);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("application/x-codlero-entry", path);
  };
  function clearDrop() {
    side.classList.remove("files-drop");
    side.querySelector(".files-drop")?.classList.remove("files-drop");
  }
  side.ondragleave = clearDrop;
  side.ondragend = () => { dragging = []; clearDrop(); };
  side.ondragover = event => {
    if (!dragging.length) return;
    clearDrop();
    const dir = destination(rowOf(event) ?? "");
    if (dragging.every(path => canMove(path, dir))) {
      event.preventDefault();
      (nodes.get(dir) ?? side).classList.add("files-drop");
    }
  };
  side.ondrop = event => {
    if (!dragging.length) return;
    event.preventDefault();
    clearDrop();
    const dir = destination(rowOf(event) ?? "");
    if (dragging.every(path => canMove(path, dir))) void run("move_entry", dragging, dir);
    dragging = [];
  };

  tree.addEventListener("focusin", (event) => {
    const path = rowOf(event);
    if (path !== undefined) setActive(path);
  });
  tree.addEventListener("click", (event) => {
    const path = rowOf(event);
    if (path === undefined || editing) return;
    select(path, event.ctrlKey || event.metaKey, event.shiftKey);
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.detail > 1) return;
    if (nodes.get(path)?.hasAttribute("aria-expanded")) setExpanded(path, !expanded.has(path));
    else openFile(path);
  });
  tree.addEventListener("keydown", (event) => {
    if (editing || event.altKey || event.metaKey || event.isComposing) return;
    if (event.ctrlKey && event.key !== " ") return;
    const handled = () => { event.preventDefault(); event.stopPropagation(); };
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      handled();
      const rect = (nodes.get(active) ?? tree).getBoundingClientRect();
      return showMenu(active, rect.left, rect.bottom);
    }
    if (!active) return;
    if (event.key === "F2") {
      handled();
      return edit("move_entry", active);
    }
    if (event.key === "Delete" && selected.size) {
      handled();
      return confirmAction(topLevel(selected), false);
    }
    if (event.key === "Escape" || event.ctrlKey) {
      handled();
      select(active, event.ctrlKey);
      return;
    }
    const action = keyAction(visibleRows(folders, expanded), active, event.key);
    if (!action) return;
    handled();
    select(action.path, false, event.shiftKey);
    if (action.type === "focus") nodes.get(action.path)?.focus();
    else if (action.type === "open") openFile(action.path);
    else setExpanded(action.path, action.type === "expand");
  });

  reset(context.projectPath());
  ws.render();
  void load();
  queueMicrotask(() => void ws.resume());
  return { refresh, toggle, dispose() { clearTimeout(changeTimer); ws.dispose(); } };
}
