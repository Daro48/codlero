/// <reference types="vite/client" />
import { invoke } from "@tauri-apps/api/core";
import hljs from "highlight.js/lib/common";
import "./files.css";
import { type Match, counterText, findMatches, matchFrom, movePosition, stepMatch } from "./files-search.ts";
import {
  type DirEntry,
  type Row,
  coalesce,
  formatLines,
  formatSize,
  isHeavy,
  keepActive,
  keyAction,
  languageFor,
  languageName,
  lineAt,
  lineStarts,
  splitColored,
  splitLines,
  visibleRows,
  widestLine,
} from "./files-tree.ts";
import { createResizer } from "./ui-resize.ts";
import { button, make } from "./view.ts";

type FileContent = { text: string | null; size: number; reason: string | null };

/** Was die Codeansicht gerade zeigt. Ohne Text stehen Titel und Hinweis in der Mitte. */
type Shown = { path: string; text: string | null; size: number | null; title: string; note: string; error: boolean };

/** Eine Textstelle und ihr Abstand zum oberen Rand der Codeansicht. */
type Place = { position: number; top: number; left: number };

const MAX_COLORED = 200 * 1024;
/** Mehr Treffer hebt die Suche nicht hervor. */
const MAX_MATCHES = 1000;
/** So viele Zeilen bilden einen Block. Der Browser berechnet nur Blöcke, die in der Nähe des Sichtbaren liegen. */
const BLOCK_LINES = 100;
const WRAP_STORAGE = "codlero.files.wrap";
const MATCHES = "files-match";
const CURRENT_MATCH = "files-match-current";

const NO_FILE: Shown = {
  path: "",
  text: null,
  size: null,
  title: "Keine Datei ausgewählt",
  note: "Wähle im Ordnerbaum eine Datei aus, dann erscheint hier ihr Inhalt.",
  error: false,
};

/** Zeichnungen auf einer Fläche von 16 x 16. */
const ICONS = {
  arrow: "m6 4 4 4-4 4",
  folder:
    "M2 12V4.5A1.5 1.5 0 0 1 3.5 3H6l1.7 2h4.8A1.5 1.5 0 0 1 14 6.5V12a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12Z",
  folderOpen:
    "M2.2 12.6V4.5A1.5 1.5 0 0 1 3.7 3H6l1.7 2h3.6a1.5 1.5 0 0 1 1.5 1.5v.9M2.2 12.6l1.5-4.3a1.3 1.3 0 0 1 1.2-.9h8.7a.9.9 0 0 1 .85 1.2l-1.4 4a1.3 1.3 0 0 1-1.2.9H3a.85.85 0 0 1-.8-.9Z",
  file: "M9 2H4.5A1.5 1.5 0 0 0 3 3.5v9A1.5 1.5 0 0 0 4.5 14h7a1.5 1.5 0 0 0 1.5-1.5V6L9 2Zm0 0v4h4",
  collapse: "m5 2.5 3 3 3-3M5 13.5l3-3 3 3M3 8h10",
  reload: "M13 8a5 5 0 1 1-1.5-3.6L13 5.8M13 2.6v3.2H9.8",
  close: "m4.5 4.5 7 7M11.5 4.5l-7 7",
  search: "M7 11.2a4.2 4.2 0 1 0 0-8.4 4.2 4.2 0 0 0 0 8.4ZM10.2 10.2l3.3 3.3",
  previous: "m4 10 4-4 4 4",
  next: "m4 6 4 4 4-4",
  wrap: "M2.5 4h11M2.5 8h8.7a2.2 2.2 0 0 1 0 4.4H8M9.6 10.8 8 12.4 9.6 14M2.5 12.4H5",
  link: "m6.4 9.6 3.2-3.2M7.2 4.6l1.3-1.3a3 3 0 0 1 4.2 4.2l-1.3 1.3M8.8 11.4l-1.3 1.3a3 3 0 0 1-4.2-4.2l1.3-1.3",
  copy: "M7 5.5h5A1.5 1.5 0 0 1 13.5 7v5a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 12V7A1.5 1.5 0 0 1 7 5.5ZM3 10.5A1.5 1.5 0 0 1 2.5 9.4V4A1.5 1.5 0 0 1 4 2.5h5.4a1.5 1.5 0 0 1 1.1.5",
  done: "m3 8.5 3.2 3.2L13 5",
};
type IconName = keyof typeof ICONS;

function icon(name: IconName): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "files-icon");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  svg.append(document.createElementNS("http://www.w3.org/2000/svg", "path"));
  setIcon(svg, name);
  return svg;
}

function setIcon(svg: Element, name: IconName) {
  const path = svg.firstElementChild!;
  if (path.getAttribute("d") !== ICONS[name]) path.setAttribute("d", ICONS[name]);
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
): { refresh(): void; toggle(): void } {
  const collapse = iconButton("collapse", "Alle zuklappen", () => collapseAll(), "Alle Ordner zuklappen");
  const reload = iconButton("reload", "Neu laden", () => refresh());
  const close = iconButton("close", "Dateien schließen", () => toggle());
  const head = make("div", "files-head");
  head.append(make("strong", "", "Dateien"), collapse, reload, close);

  const treeNote = make("p", "hint files-note");
  treeNote.setAttribute("role", "status");
  const tree = make("div", "files-tree");
  tree.setAttribute("role", "tree");
  tree.setAttribute("aria-label", "Ordnerstruktur");
  const side = make("div", "files-side");
  side.append(treeNote, tree);

  const folderPath = make("span", "files-crumbs");
  const fileName = make("strong", "files-crumb-name");
  const filePath = make("div", "files-path");
  filePath.append(folderPath, fileName);
  const searchButton = iconButton("search", "In der Datei suchen", () => openSearch(), "In der Datei suchen (Strg+F)");
  const wrapButton = iconButton("wrap", "Zeilenumbruch", () => toggleWrap(), "Lange Zeilen umbrechen");
  const copyPath = iconButton("link", "Pfad kopieren", () => void copyText(copyPath, shown.path, "Pfad kopiert"));
  const copy = iconButton("copy", "Inhalt kopieren", () => void copyText(copy, shown.text ?? "", "Inhalt kopiert"));
  const fileBar = make("div", "files-bar");
  fileBar.append(filePath, searchButton, wrapButton, copyPath, copy);

  const searchInput = make("input", "files-search-input");
  searchInput.type = "text";
  searchInput.placeholder = "Suchen";
  searchInput.autocomplete = "off";
  searchInput.spellcheck = false;
  searchInput.setAttribute("aria-label", "In der Datei suchen");
  const counter = make("span", "files-counter");
  counter.setAttribute("role", "status");
  const previous = iconButton("previous", "Voriger Treffer", () => step(-1), "Voriger Treffer (Umschalt+Enter)");
  const next = iconButton("next", "Nächster Treffer", () => step(1), "Nächster Treffer (Enter)");
  const closeFind = iconButton("close", "Suche schließen", () => closeSearch(), "Suche schließen (Escape)");
  const searchBar = make("div", "files-search");
  searchBar.setAttribute("role", "search");
  searchBar.append(searchInput, counter, previous, next, closeFind);

  const text = make("pre", "files-text");
  const scroller = make("div", "files-code");
  scroller.tabIndex = 0;
  scroller.setAttribute("role", "region");
  scroller.setAttribute("aria-label", "Dateiinhalt");
  scroller.append(text);
  const empty = emptyState("file");
  empty.node.setAttribute("role", "status");

  const facts = make("span", "files-facts");
  const copied = make("span", "files-copied");
  copied.setAttribute("role", "status");
  const info = make("div", "files-info");
  info.append(facts, copied);
  const viewer = make("div", "files-viewer");
  viewer.append(fileBar, searchBar, scroller, empty.node, info);

  const body = make("div", "files-body");
  body.append(side, createResizer(side, { edge: "right", name: "tree", label: "Breite des Ordnerbaums" }), viewer);
  const noProject = emptyState(
    "folder",
    "Noch kein Projekt geöffnet",
    "Wähle zuerst einen Projektordner, dann siehst du hier seine Dateien.",
  ).node;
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
  let fileRequest = 0;
  let copyTimer = 0;
  let opener: Element | null = null;

  /** Der gezeichnete Text mit einheitlichen Umbrüchen. Genau so steht er auch in `text`. */
  let content = "";
  /** Wo die Zeilen in `content` beginnen. */
  let starts: number[] = [];
  let place: Place = { position: 0, top: 0, left: 0 };
  let wrap = localStorage.getItem(WRAP_STORAGE) === "true";

  let searching = false;
  let matches: Match[] = [];
  let ranges: StaticRange[] = [];
  let current = -1;
  /** Ab hier sucht die nächste Eingabe. */
  let searchFrom = 0;
  let currentLine: Element | null = null;

  // --- Ordnerbaum ---

  function folderNote({ path, isDir, expanded: open }: Row): string {
    if (!isDir || !open) return "";
    const known = folders.get(path);
    return folderErrors.get(path) ?? (known ? (known.length ? "" : "leer") : "lädt …");
  }

  function buildRow(path: string): HTMLElement {
    const node = make("div");
    node.dataset.path = path;
    node.setAttribute("role", "treeitem");
    node.append(icon("arrow"), icon("file"), make("span", "files-name"), make("span", "files-hint"));
    return node;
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
    const [, symbol, name, hint] = node.children;
    setIcon(symbol, row.isDir ? (row.expanded ? "folderOpen" : "folder") : "file");
    if (name.textContent !== row.name) name.textContent = row.name;
    if (hint.textContent !== note) hint.textContent = note;
    hint.classList.toggle("error", folderErrors.has(row.path));
  }

  /** Gleicht die Zeilen ab, statt sie neu zu bauen. So bleiben Fokus und Scrollposition erhalten. */
  function drawTree() {
    const rows = visibleRows(folders, expanded);
    const hadFocus = tree.contains(document.activeElement);
    const scrollTop = side.scrollTop;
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
        node = buildRow(row.path);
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
    drawTree();
    if (open) refresh();
  }

  function collapseAll() {
    expanded.clear();
    drawTree();
  }

  function openFile(path: string) {
    const before = nodes.get(openPath);
    before?.setAttribute("aria-selected", "false");
    openPath = path;
    nodes.get(path)?.setAttribute("aria-selected", "true");
    void loadFile();
  }

  // --- Codeansicht ---

  const colorsFor = (path: string, value: string) =>
    value.length < MAX_COLORED && Boolean(hljs.getLanguage(languageFor(path)));

  /**
   * Zeichnet den Text mit einem Element je Zeile. Die Nummer kommt aus dem CSS und gehört nicht zum Text,
   * der Umbruch steht mit in der Zeile. So entspricht `text.textContent` genau `content`.
   */
  function paint(path: string, value: string) {
    content = value.replace(/\r\n?/g, "\n");
    const lines = splitLines(content);
    starts = lineStarts(lines);
    const language = languageFor(path);
    const colored = colorsFor(path, value)
      ? splitColored(hljs.highlight(content, { language, ignoreIllegals: true }).value)
      : null;
    const blocks: HTMLElement[] = [];
    lines.forEach((line, index) => {
      if (index % BLOCK_LINES === 0) {
        const block = make("span", "files-block");
        block.style.setProperty("--files-lines", String(Math.min(BLOCK_LINES, lines.length - index)));
        blocks.push(block);
      }
      const node = make("span", "files-line");
      node.dataset.line = String(index + 1);
      // highlight.js maskiert den Dateiinhalt, nur deshalb ist innerHTML hier erlaubt.
      if (colored) node.innerHTML = colored[index];
      else node.textContent = line;
      blocks.at(-1)!.append(node);
    });
    text.style.setProperty("--files-digits", String(String(lines.length).length));
    text.style.setProperty("--files-columns", String(widestLine(lines)));
    text.replaceChildren(...blocks);
  }

  const lineNode = (line: number) => text.children[Math.floor(line / BLOCK_LINES)].children[line % BLOCK_LINES];

  /** Das erste Element, das unterhalb von `y` noch zu sehen ist. */
  function firstBelow(elements: HTMLCollection, y: number): number {
    let low = 0;
    let high = elements.length - 1;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (elements[middle].getBoundingClientRect().bottom > y) high = middle;
      else low = middle + 1;
    }
    return low;
  }

  /** Merkt sich die oberste sichtbare Zeile. Eine Scrollhöhe allein stimmt nach einem Umbruch nicht mehr. */
  function currentPlace(): Place {
    const { top } = scroller.getBoundingClientRect();
    const block = firstBelow(text.children, top);
    const line = block * BLOCK_LINES + firstBelow(text.children[block].children, top);
    return {
      position: starts[line],
      top: lineNode(line).getBoundingClientRect().top - top,
      left: scroller.scrollLeft,
    };
  }

  function returnTo({ position, top, left }: Place) {
    const node = lineNode(lineAt(starts, position));
    const move = () => {
      const distance = node.getBoundingClientRect().top - scroller.getBoundingClientRect().top - top;
      if (node.isConnected && Math.abs(distance) >= 1) scroller.scrollTop += distance;
    };
    move();
    scroller.scrollLeft = left;
    // Mit Umbruch kennt der Browser die Höhe der Blöcke darüber erst nach dem Zeichnen.
    if (wrap) requestAnimationFrame(move);
  }

  /** Zeigt eine Datei an. Bei unverändertem Inhalt bleibt alles stehen, auch eine Markierung im Text. */
  function show(next: Shown) {
    const same = next.path === shown.path;
    if (same && next.text === shown.text && next.size === shown.size && next.note === shown.note) return;
    const textChanged = !same || next.text !== shown.text;
    if (same && textChanged && shown.text) place = currentPlace();
    const lostFocus = !next.text && [searchBar, scroller].some((node) => node.contains(document.activeElement));
    shown = next;

    const parts = next.path.split("/");
    fileBar.hidden = info.hidden = !next.path;
    fileName.textContent = parts.pop() ?? "";
    folderPath.replaceChildren(...parts.map((part) => make("span", "files-crumb", part)));
    folderPath.hidden = !parts.length;
    filePath.title = next.path;
    searchButton.disabled = wrapButton.disabled = copy.disabled = !next.text;
    empty.title.textContent = next.title;
    empty.note.textContent = next.note;
    empty.node.classList.toggle("files-failed", next.error);
    empty.node.hidden = Boolean(next.text);
    scroller.hidden = !next.text;
    searchBar.hidden = !searching || !next.text;
    if (lostFocus) nodes.get(active)?.focus({ preventScroll: true });

    if (textChanged) {
      resetCopy();
      clearMatches();
      const before = same ? content : "";
      if (!same) {
        content = "";
        searchFrom = 0;
        place = { position: 0, top: 0, left: 0 };
      }
      if (next.text) {
        const selected = same && before ? selectedCode() : null;
        const offsets = selected && selectionOffsets(selected);
        paint(next.path, next.text);
        if (same) {
          if (offsets) restoreSelection(before, offsets);
          place.position = movePosition(before, content, place.position);
          searchFrom = movePosition(before, content, searchFrom);
          returnTo(place);
        } else {
          scroller.scrollTo(0, 0);
        }
        if (searching) search(!same);
      } else {
        text.replaceChildren();
      }
    }
    showFacts();
  }

  /** Sprache, Zeilen und Größe unter dem Code. */
  function showFacts() {
    const { path, text: value, size } = shown;
    const parts = [languageName(path) || (value === null ? "" : "Text")];
    if (value) parts.push(formatLines(starts.length));
    if (size !== null) parts.push(formatSize(size));
    const plain = Boolean(value) && value!.length >= MAX_COLORED;
    if (plain) parts.push("ohne Syntaxfarben");
    facts.textContent = parts.filter(Boolean).join(" · ");
    facts.title = plain ? "Große Dateien werden ohne Syntaxfarben gezeigt." : "";
  }

  async function loadFile() {
    if (!openPath) return;
    const path = openPath;
    const request = ++fileRequest;
    let next: Shown;
    try {
      const { text, size, reason } = await invoke<FileContent>("read_file", { projectPath: project, path });
      const title = text === null ? "Keine Vorschau möglich" : text ? "" : "Die Datei ist leer";
      const note = reason ?? (text === "" ? "Sobald etwas darin steht, erscheint es hier." : "");
      next = { path, text, size, title, note, error: false };
    } catch (err) {
      next = { path, text: null, size: null, title: "Die Datei lässt sich nicht öffnen", note: String(err), error: true };
    }
    // Ein geschlossener Bereich hat keine Maße. Beim Öffnen wird ohnehin neu gelesen.
    if (request === fileRequest && context.projectPath() === project && !root.hidden) show(next);
  }

  function showWrap() {
    scroller.classList.toggle("files-wrap", wrap);
    wrapButton.setAttribute("aria-pressed", String(wrap));
  }

  function toggleWrap() {
    const top = currentPlace();
    wrap = !wrap;
    localStorage.setItem(WRAP_STORAGE, String(wrap));
    showWrap();
    returnTo({ ...top, left: 0 });
  }

  // --- Kopieren ---

  function resetCopy() {
    clearTimeout(copyTimer);
    copied.textContent = "";
    setIcon(copyPath.firstElementChild!, "link");
    setIcon(copy.firstElementChild!, "copy");
  }

  async function copyText(from: HTMLButtonElement, value: string, done: string) {
    if (!value) return;
    resetCopy();
    try {
      await navigator.clipboard.writeText(value);
      resetCopy();
      copied.textContent = done;
      setIcon(from.firstElementChild!, "done");
    } catch (err) {
      console.error(err);
      copied.textContent = "Kopieren ging nicht";
    }
    copyTimer = window.setTimeout(resetCopy, 2000);
  }

  /** Der markierte Teil des Codes, auch wenn die Markierung darüber hinausreicht. */
  function selectedCode(): Range | null {
    const selection = getSelection();
    if (!selection?.rangeCount || selection.isCollapsed || !selection.containsNode(text, true)) return null;
    const range = selection.getRangeAt(0).cloneRange();
    const whole = document.createRange();
    whole.selectNodeContents(text);
    if (range.compareBoundaryPoints(Range.START_TO_START, whole) < 0) range.setStart(text, 0);
    if (range.compareBoundaryPoints(Range.END_TO_END, whole) > 0) range.setEnd(text, text.childNodes.length);
    return range.collapsed ? null : range;
  }

  // --- Suche ---

  function selectionOffsets(range: Range) {
    const prefix = document.createRange();
    prefix.setStart(text, 0);
    prefix.setEnd(range.startContainer, range.startOffset);
    const start = prefix.toString().length;
    return { start, end: start + range.toString().length, backwards: getSelection()?.direction === "backward" };
  }

  function restoreSelection(before: string, offsets: ReturnType<typeof selectionOffsets>) {
    const start = movePosition(before, content, offsets.start);
    const end = movePosition(before, content, offsets.end, true);
    if (start >= end || end > content.length) return;
    const [range] = rangesOf([{ start, end }]);
    const { startContainer: a, startOffset: i, endContainer: b, endOffset: j } = range;
    if (offsets.backwards) getSelection()?.setBaseAndExtent(b, j, a, i);
    else getSelection()?.setBaseAndExtent(a, i, b, j);
  }

  function clearMatches() {
    matches = [];
    ranges = [];
    current = -1;
    markMatches();
  }

  /** Übersetzt die Treffer in Stellen im Dokument. Sie sind sortiert, deshalb reicht ein Durchgang. */
  function rangesOf(found: Match[]): StaticRange[] {
    let line = -1;
    let walker: TreeWalker | undefined;
    let node: Node | null = null;
    let nodeStart = 0;
    /** `end` bleibt am Ende eines Textknotens stehen, statt in den nächsten zu wechseln. */
    const locate = (position: number, end: boolean) => {
      // Das Ende einer Auswahl kann in einer anderen Zeile liegen.
      const target = lineAt(starts, end ? position - 1 : position);
      if (target !== line) {
        line = target;
        walker = document.createTreeWalker(lineNode(line), NodeFilter.SHOW_TEXT);
        node = walker.nextNode();
        nodeStart = starts[line];
      }
      while (node && position - nodeStart + (end ? 0 : 1) > node.nodeValue!.length) {
        nodeStart += node.nodeValue!.length;
        node = walker!.nextNode();
      }
      return { container: node!, offset: position - nodeStart };
    };
    return found.map((match) => {
      const start = locate(match.start, false);
      const end = locate(match.end, true);
      return new StaticRange({
        startContainer: start.container,
        startOffset: start.offset,
        endContainer: end.container,
        endOffset: end.offset,
      });
    });
  }

  /** Färbt die Treffer, ohne den Code anzufassen. Kennt der Browser das nicht, bleibt die Zeile hervorgehoben. */
  function markMatches() {
    currentLine?.classList.remove("files-line-current");
    currentLine = current < 0 ? null : lineNode(lineAt(starts, matches[current].start));
    currentLine?.classList.add("files-line-current");
    if (typeof Highlight === "undefined" || !CSS.highlights) return;
    if (current < 0) {
      CSS.highlights.delete(MATCHES);
      CSS.highlights.delete(CURRENT_MATCH);
      return;
    }
    CSS.highlights.set(MATCHES, new Highlight(...ranges));
    const top = new Highlight(ranges[current]);
    top.priority = 1;
    CSS.highlights.set(CURRENT_MATCH, top);
  }

  /** Sucht den eingegebenen Text. Mit `jump` rückt der nächste Treffer in den Blick. */
  function search(jump: boolean) {
    const query = searchInput.value;
    const found = findMatches(content, query, MAX_MATCHES);
    matches = found.matches;
    ranges = rangesOf(matches);
    current = matchFrom(matches, searchFrom, jump);
    markMatches();
    showCounter(query, found.more);
    if (jump) reveal();
  }

  function showCounter(query: string, more: boolean) {
    counter.textContent = counterText(query, current, matches.length, more);
    counter.classList.toggle("error", Boolean(query) && !matches.length);
    counter.dataset.more = String(more);
    // Gesperrte Knöpfe verlören den Fokus, wenn ein Agent die Datei ändert.
    for (const node of [previous, next]) node.setAttribute("aria-disabled", String(!matches.length));
  }

  /** Holt den aktuellen Treffer in den Blick, wenn er nicht schon gut zu sehen ist. */
  function reveal() {
    if (current < 0) return;
    const range = document.createRange();
    const { startContainer, startOffset, endContainer, endOffset } = ranges[current];
    range.setStart(startContainer, startOffset);
    range.setEnd(endContainer, endOffset);
    searchFrom = matches[current].start;
    const gutter = parseFloat(getComputedStyle(currentLine!).paddingLeft);

    const move = () => {
      if (!startContainer.isConnected) return;
      const view = scroller.getBoundingClientRect();
      const hit = range.getBoundingClientRect();
      const top = hit.top - view.top;
      if (top < hit.height || top + 2 * hit.height > scroller.clientHeight) {
        scroller.scrollTop += top - scroller.clientHeight / 2;
      }
      const left = hit.left - view.left;
      const right = left + hit.width;
      const space = scroller.clientWidth - gutter;
      if (left >= gutter && right <= scroller.clientWidth) return;
      // Am liebsten ganz nach links, dort liest es sich am besten.
      const fits = right + scroller.scrollLeft <= scroller.clientWidth;
      scroller.scrollLeft = fits ? 0 : scroller.scrollLeft + left - gutter - space / 3;
    };
    move();
    // Mit Umbruch kennt der Browser die Höhe der Blöcke darüber erst nach dem Zeichnen.
    if (wrap) requestAnimationFrame(move);
  }

  function step(direction: 1 | -1) {
    if (!matches.length) return;
    current = stepMatch(current, matches.length, direction);
    markMatches();
    showCounter(searchInput.value, counter.dataset.more === "true");
    reveal();
  }

  /** Öffnet die Suche oder geht wieder ins Suchfeld. Eine Markierung in einer Zeile wird zum Suchtext. */
  function openSearch() {
    if (!shown.text) return;
    const marked = selectedCode();
    const words = marked?.toString() ?? "";
    const useMarked = Boolean(words.trim()) && !words.includes("\n") && words.length <= 200;
    if (marked && useMarked) {
      searchInput.value = words;
      searchFrom = selectionOffsets(marked).start;
    } else if (!searching) {
      searchFrom = currentPlace().position;
    }
    const start = useMarked || !searching;
    searching = true;
    searchBar.hidden = false;
    if (start) search(true);
    searchInput.focus();
    searchInput.select();
  }

  function closeSearch() {
    const hadFocus = searchBar.contains(document.activeElement);
    searching = false;
    searchBar.hidden = true;
    clearMatches();
    if (hadFocus) scroller.focus({ preventScroll: true });
  }

  // --- Laden ---

  async function loadFolder(path: string) {
    const from = project;
    const target = folders;
    let entries: DirEntry[] | undefined;
    let error = "";
    try {
      entries = await invoke<DirEntry[]>("list_dir", { projectPath: from, path });
    } catch (err) {
      error = String(err);
    }
    if (target !== folders || from !== context.projectPath()) return;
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
    body.hidden = collapse.disabled = reload.disabled = !project;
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

  // --- Bedienung ---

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

  root.addEventListener("keydown", (event) => {
    if (event.altKey || event.metaKey || event.shiftKey || event.isComposing) return;
    if (event.ctrlKey && event.key.toLowerCase() === "f") {
      // Auch ohne offene Datei, sonst käme die Suche des Browsers.
      event.preventDefault();
      openSearch();
    } else if (event.key === "Escape" && !searchBar.hidden) {
      event.preventDefault();
      closeSearch();
    }
  });
  searchInput.addEventListener("input", () => search(true));
  searchInput.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
    event.preventDefault();
    step(event.shiftKey ? -1 : 1);
  });

  scroller.addEventListener("keydown", (event) => {
    if (!event.ctrlKey || event.altKey || event.shiftKey || event.key.toLowerCase() !== "a") return;
    // Sonst markiert der Browser die ganze Seite.
    event.preventDefault();
    getSelection()?.selectAllChildren(text);
  });
  scroller.addEventListener("copy", (event) => {
    const range = selectedCode();
    if (!range || !event.clipboardData) return;
    event.preventDefault();
    // Der Browser setzte zwischen die Zeilen zusätzliche Umbrüche. Die Art der Umbrüche bleibt wie in der Datei.
    const value = range.toString();
    event.clipboardData.setData("text/plain", shown.text?.includes("\r\n") ? value.replaceAll("\n", "\r\n") : value);
  });

  showWrap();
  // Der Ausgangszustand ohne Projekt, `show` würde bei gleichem Inhalt nichts tun.
  shown = { ...NO_FILE, note: "" };
  reset("");
  return { refresh, toggle };
}
