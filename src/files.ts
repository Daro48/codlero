/// <reference types="vite/client" />
import { invoke } from "@tauri-apps/api/core";
import hljs from "highlight.js/lib/common";
import "./files.css";
import {
  type DirEntry,
  type Row,
  coalesce,
  isHeavy,
  keepActive,
  keyAction,
  languageFor,
  lineNumbers,
  visibleRows,
} from "./files-tree.ts";
import { createResizer } from "./ui-resize.ts";
import { button, make } from "./view.ts";

type FileContent = { text: string | null; size: number; reason: string | null };

/** Was die Codeansicht gerade zeigt. */
type Shown = { path: string; text: string | null; note: string; error: boolean };

const MAX_COLORED = 200 * 1024;
const NO_FILE: Shown = { path: "", text: null, note: "Wähle im Ordnerbaum eine Datei aus.", error: false };

export function createFilesPanel(
  root: HTMLElement,
  context: { projectPath: () => string },
): { refresh(): void; toggle(): void } {
  const reload = button("Neu laden", "quiet", () => refresh());
  const close = button("×", "quiet", () => toggle());
  close.title = "Schließen";
  close.setAttribute("aria-label", "Dateien schließen");
  const head = make("div", "files-head");
  head.append(make("strong", "", "Dateien"), reload, close);

  const treeNote = make("p", "hint files-note");
  treeNote.setAttribute("role", "status");
  const tree = make("div", "files-tree");
  tree.setAttribute("role", "tree");
  tree.setAttribute("aria-label", "Ordnerstruktur");
  const side = make("div", "files-side");
  side.append(treeNote, tree);

  const filePath = make("span", "files-path");
  const copy = button("Kopieren", "quiet", () => void copyText());
  const fileBar = make("div", "files-bar");
  fileBar.append(filePath, copy);
  const fileNote = make("p", "hint files-note");
  fileNote.setAttribute("role", "status");
  const numbers = make("div", "files-numbers");
  numbers.setAttribute("aria-hidden", "true");
  const code = make("code");
  const pre = make("pre", "files-text");
  pre.append(code);
  const scroller = make("div", "files-code");
  scroller.tabIndex = 0;
  scroller.setAttribute("role", "region");
  scroller.setAttribute("aria-label", "Dateiinhalt");
  scroller.append(numbers, pre);
  const viewer = make("div", "files-viewer");
  viewer.append(fileBar, fileNote, scroller);

  const body = make("div", "files-body");
  body.append(side, createResizer(side, { edge: "right", name: "tree", label: "Breite des Ordnerbaums" }), viewer);
  const noProject = make("p", "hint files-note", "Wähle zuerst einen Projektordner.");
  const panel = make("div", "files-panel");
  panel.append(head, noProject, body);
  root.replaceChildren(panel);

  let project = "";
  let folders = new Map<string, DirEntry[]>();
  let folderErrors = new Map<string, string>();
  let expanded = new Set<string>();
  let nodes = new Map<string, HTMLElement>();
  /** Die Zeile, auf der die Tastatur steht. */
  let active = "";
  let openPath = "";
  let shown = NO_FILE;
  let scroll = { top: 0, left: 0 };
  let fileRequest = 0;
  let copyTimer = 0;
  let opener: Element | null = null;

  // --- Ordnerbaum ---

  function folderNote({ path, isDir, expanded: open }: Row): string {
    if (!isDir || !open) return "";
    const known = folders.get(path);
    return folderErrors.get(path) ?? (known ? (known.length ? "" : "leer") : "lädt …");
  }

  function renderRow(node: HTMLElement, row: Row) {
    const note = folderNote(row);
    node.className = isHeavy(row) ? "files-row files-heavy" : "files-row";
    node.title = note ? `${row.path}: ${note}` : row.path;
    node.tabIndex = row.path === active ? 0 : -1;
    node.style.setProperty("--files-level", String(row.level));
    node.setAttribute("aria-level", String(row.level));
    node.setAttribute("aria-posinset", String(row.position));
    node.setAttribute("aria-setsize", String(row.siblings));
    if (row.isDir) {
      node.setAttribute("aria-expanded", String(row.expanded));
      node.removeAttribute("aria-selected");
    } else {
      node.removeAttribute("aria-expanded");
      node.setAttribute("aria-selected", String(row.path === openPath));
    }
    const [name, hint] = node.children;
    if (name.textContent !== row.name) name.textContent = row.name;
    if (hint.textContent !== note) hint.textContent = note;
    hint.classList.toggle("error", folderErrors.has(row.path));
  }

  /** Gleicht die Zeilen ab, statt sie neu zu bauen. So bleiben Fokus und Scrollposition erhalten. */
  function drawTree() {
    const rows = visibleRows(folders, expanded);
    const hadFocus = tree.contains(document.activeElement);
    active = keepActive(rows, active);

    const visible = new Set(rows.map(({ path }) => path));
    for (const [path, node] of nodes) {
      if (visible.has(path)) continue;
      node.remove();
      nodes.delete(path);
    }
    let next = tree.firstElementChild;
    for (const row of rows) {
      let node = nodes.get(row.path);
      if (!node) {
        node = make("div");
        node.dataset.path = row.path;
        node.setAttribute("role", "treeitem");
        node.append(make("span", "files-name"), make("span", "files-hint"));
        nodes.set(row.path, node);
      }
      renderRow(node, row);
      if (node === next) next = next.nextElementSibling;
      else tree.insertBefore(node, next);
    }
    if (hadFocus && !tree.contains(document.activeElement)) nodes.get(active)?.focus({ preventScroll: true });

    const error = folderErrors.get("");
    treeNote.textContent = error ?? (rows.length ? "" : folders.has("") ? "Der Ordner ist leer." : "Wird geladen …");
    treeNote.classList.toggle("error", Boolean(error));
    treeNote.hidden = !treeNote.textContent;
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
    drawTree();
    if (open) refresh();
  }

  function openFile(path: string) {
    const before = nodes.get(openPath);
    before?.setAttribute("aria-selected", "false");
    openPath = path;
    nodes.get(path)?.setAttribute("aria-selected", "true");
    void loadFile();
  }

  // --- Codeansicht ---

  function paint(path: string, text: string) {
    const lines = text.replaceAll("\r\n", "\n");
    const language = languageFor(path);
    if (text.length < MAX_COLORED && hljs.getLanguage(language)) {
      // highlight.js maskiert den Dateiinhalt, nur deshalb ist innerHTML hier erlaubt.
      code.innerHTML = hljs.highlight(lines, { language, ignoreIllegals: true }).value;
    } else {
      code.textContent = lines;
    }
    numbers.textContent = lineNumbers(lines);
  }

  /** Zeigt eine Datei an. Bei unverändertem Inhalt bleibt alles stehen, auch eine Markierung im Text. */
  function show(next: Shown) {
    const same = next.path === shown.path;
    if (same && next.text === shown.text && next.note === shown.note) return;
    if (!same) scroll = { top: 0, left: 0 };
    else if (shown.text) scroll = { top: scroller.scrollTop, left: scroller.scrollLeft };
    const textChanged = !same || next.text !== shown.text;
    shown = next;

    fileBar.hidden = !next.path;
    filePath.textContent = filePath.title = next.path;
    copy.disabled = !next.text;
    fileNote.textContent = next.note;
    fileNote.hidden = !next.note;
    fileNote.classList.toggle("error", next.error);
    scroller.hidden = !next.text;
    if (!textChanged) return;
    resetCopy();
    if (next.text) {
      paint(next.path, next.text);
      scroller.scrollTo(scroll);
    } else {
      code.textContent = numbers.textContent = "";
    }
  }

  async function loadFile() {
    if (!openPath) return;
    const path = openPath;
    const request = ++fileRequest;
    let next: Shown;
    try {
      const { text, reason } = await invoke<FileContent>("read_file", { projectPath: project, path });
      let note = reason ?? "";
      if (text === "") note = "Die Datei ist leer.";
      else if (text && text.length >= MAX_COLORED) note = "Große Datei, deshalb ohne Syntaxfarben.";
      next = { path, text, note, error: false };
    } catch (err) {
      next = { path, text: null, note: String(err), error: true };
    }
    if (request === fileRequest && context.projectPath() === project) show(next);
  }

  function resetCopy() {
    clearTimeout(copyTimer);
    copy.textContent = "Kopieren";
  }

  async function copyText() {
    if (!shown.text) return;
    clearTimeout(copyTimer);
    try {
      await navigator.clipboard.writeText(shown.text);
      copy.textContent = "Kopiert";
    } catch {
      copy.textContent = "Kopieren ging nicht";
    }
    copyTimer = window.setTimeout(resetCopy, 2000);
  }

  // --- Laden ---

  async function loadFolder(path: string) {
    const from = project;
    let entries: DirEntry[] | undefined;
    let error = "";
    try {
      entries = await invoke<DirEntry[]>("list_dir", { projectPath: from, path });
    } catch (err) {
      error = String(err);
    }
    if (from !== project) return;
    if (entries) {
      folders.set(path, entries);
      folderErrors.delete(path);
    } else {
      folders.delete(path);
      folderErrors.set(path, error);
    }
  }

  /** Liest die sichtbaren Ordner und die offene Datei neu. */
  const load = coalesce(async () => {
    if (root.hidden || !project) return;
    const from = project;
    const open = visibleRows(folders, expanded).filter((row) => row.expanded);
    await Promise.all([loadFile(), ...["", ...open.map(({ path }) => path)].map(loadFolder)]);
    if (from === project) drawTree();
  });

  function reset(projectPath: string) {
    project = projectPath;
    folders = new Map();
    folderErrors = new Map();
    expanded = new Set();
    nodes = new Map();
    active = openPath = "";
    fileRequest++;
    tree.replaceChildren();
    show(NO_FILE);
    drawTree();
    noProject.hidden = Boolean(project);
    body.hidden = reload.disabled = !project;
  }

  function refresh() {
    if (root.hidden) return;
    const projectPath = context.projectPath();
    if (projectPath !== project) reset(projectPath);
    void load();
  }

  function toggle() {
    const hadFocus = root.contains(document.activeElement);
    root.hidden = !root.hidden;
    if (!root.hidden) {
      opener = document.activeElement;
      refresh();
    } else if (hadFocus && opener instanceof HTMLElement) {
      opener.focus();
    }
  }

  const rowOf = (event: Event) =>
    (event.target as Element).closest<HTMLElement>("[role=treeitem]")?.dataset.path;

  tree.addEventListener("focusin", (event) => {
    const path = rowOf(event);
    if (path !== undefined) setActive(path);
  });
  tree.addEventListener("click", (event) => {
    const path = rowOf(event);
    if (path === undefined) return;
    if (nodes.get(path)?.hasAttribute("aria-expanded")) setExpanded(path, !expanded.has(path));
    else openFile(path);
  });
  tree.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const action = keyAction(visibleRows(folders, expanded), active, event.key);
    if (!action) return;
    event.preventDefault();
    if (action.type === "focus") nodes.get(action.path)?.focus();
    else if (action.type === "open") openFile(action.path);
    else setExpanded(action.path, action.type === "expand");
  });

  // Der Ausgangszustand ohne Projekt, `show` würde bei gleichem Inhalt nichts tun.
  shown = { ...NO_FILE, note: "" };
  reset("");
  return { refresh, toggle };
}
