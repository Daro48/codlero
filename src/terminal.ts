/// <reference types="vite/client" />
import { Channel, invoke } from "@tauri-apps/api/core";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { FitAddon } from "@xterm/addon-fit";
import { type IMarker, type ITheme, Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import "./terminal.css";
import { samePath } from "./chat.ts";
import { type Match, countLabel, findMatches, matchAt, nearestMatch, stepMatch } from "./terminal-search.ts";
import { countLines, lastLines, previewText, withoutLastBreak } from "./terminal-text.ts";
import { zoomKey } from "./zoom-steps.ts";
import { button, make } from "./view.ts";
import { consumeRun, type TerminalRun } from "./terminal-run.ts";

import { sessionEvents } from "./terminal-session-events.ts";
import { linkFiles } from "./terminal-session-links.ts";

type Group = { direction: "row" | "column" };
type Notice = { text: string; error?: boolean; restart?: boolean };

/** Eine Shell mit ihrer Anzeige. Sie läuft weiter, auch wenn gerade eine andere oder ein anderes Projekt offen ist. */
type Session = {
  run?: TerminalRun;
  shell?: string;
  group: Group;
  events: ReturnType<typeof sessionEvents>;
  id: string;
  path: string;
  /** Steht im Reiter und ist im Projekt eindeutig. */
  number: number;
  /** Wann sie zuletzt gezeigt wurde. Die höchste Zahl im Projekt ist die aktuelle. */
  used: number;
  tab: { root: HTMLElement; open: HTMLButtonElement; close: HTMLButtonElement };
  term: Terminal;
  fit: FitAddon;
  screen: HTMLElement;
  state: "starting" | "running" | "ended";
  notice: Notice;
  /** Mehrzeiliger Text, der erst nach einer Rückfrage eingefügt wird. */
  pasting?: string;
  /** Eingaben, die noch nicht bei der Shell sind. */
  input: string;
  /** Größe, die das Backend zuletzt bekommen hat. */
  size: string;
  sending: boolean;
};

const SCROLLBACK = 5000;
const NO_NOTICE: Notice = { text: "" };
/** So lange sammelt die Suche neue Ausgabe, bevor sie neu zählt. */
const SEARCH_DELAY = 150;

const ICONS = {
  add: "M8 3v10M3 8h10",
  close: "m4.5 4.5 7 7M11.5 4.5l-7 7",
  search: "M11.2 7a4.2 4.2 0 1 1-8.4 0 4.2 4.2 0 0 1 8.4 0Zm-1 3.2 3.3 3.3",
  clear: "M2.5 4h11M2.5 8h6M2.5 12h5M10 9l4 4M14 9l-4 4",
  restart: "M13 8a5 5 0 1 1-1.5-3.6L13 5.9M13 2.7v3.2H9.8",
  previous: "m4 10 4-4 4 4",
  next: "m4 6 4 4 4-4",
  end: "M8 2.5V10M4.5 6.8 8 10.2l3.5-3.4M4 13.5h8",
};

const sharedIcons = Object.values(import.meta.glob<{
  icon(name: string, size?: number): SVGSVGElement
}>("./ui-icon[s].ts", { eager: true }))[0]

function icon(name: keyof typeof ICONS): SVGSVGElement {
  const names = { add: "plus", close: "x", search: "search", restart: "refresh-cw", previous: "chevron-up", next: "chevron-down" };
  if (sharedIcons && name !== "clear" && name !== "end") return sharedIcons.icon(names[name]);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "term-icon");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}

/** Ein Knopf nur mit Symbol. Der Name ist vorlesbar, der Hinweis ergänzt etwa die Taste. */
function iconButton(name: keyof typeof ICONS, label: string, onClick: () => void, hint = ""): HTMLButtonElement {
  const node = button("", "term-button", onClick);
  node.append(icon(name));
  node.title = hint ? `${label} (${hint})` : label;
  node.setAttribute("aria-label", label);
  return node;
}

const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? "";
const sizeOf = ({ cols, rows }: Terminal) => `${cols}x${rows}`;

export function createTerminalPanel(root: HTMLElement, context: { projectPath: () => string }) {
  const project = make("span", "term-project");
  const searchButton = iconButton("search", "Suchen", () => (searchBar.hidden ? openSearch() : closeSearch()), "Strg+F");
  const clearButton = iconButton("clear", "Anzeige und Verlauf leeren", () => clear());
  const restartButton = iconButton("restart", "Shell neu starten", () => restart(), "beendet laufende Programme");
  const closeButton = iconButton("close", "Terminal schließen", () => toggle(), "Strg+Ö");
  searchButton.setAttribute("aria-expanded", "false");
  const tools = make("div", "term-tools");
  const shells = make("select", "term-shell");
  shells.title = "Shell für neue Terminals";
  shells.setAttribute("aria-label", shells.title);
  shells.add(new Option("Standard", ""));
  function action(label: string, title: string, click: () => void) {
    const node = button(label, "term-action", click);
    node.title = title;
    node.setAttribute("aria-label", title);
    return node;
  }
  tools.append(shells,
    action("◫", "Vertikal teilen", () => split("row")),
    action("⬒", "Horizontal teilen", () => split("column")),
    action("✎", "Reiter umbenennen", () => shown && rename(shown)),
    action("Ctrl+C", "Programm unterbrechen", () => {
      if (!shown || shown.state === "ended") return;
      shown.input += "\x03";
      void sync(shown);
      shown.term.focus();
    }),
    action("Ask", "Mit Ask analysieren", () => {
      if (!shown || shown.path !== context.projectPath()) return;
      if (!shown.events.ask(shown.term.getSelection())) {
        noticeBar.hidden = false;
        noticeText.textContent = "Markiere die Ausgabe, die Ask analysieren soll.";
      }
    }),
    searchButton, clearButton, restartButton, closeButton);
  const title = make("strong", "", "Terminal");
  const tabs = make("div", "term-tabs");
  tabs.setAttribute("role", "group");
  tabs.setAttribute("aria-label", "Offene Terminals");
  const addButton = iconButton("add", "Weiteres Terminal öffnen", () => add());
  const head = make("div", "term-head");
  head.append(title, tabs, addButton, project, tools);

  const searchInput = make("input", "term-search-input");
  searchInput.placeholder = "Suchen";
  searchInput.spellcheck = false;
  searchInput.autocomplete = "off";
  searchInput.setAttribute("aria-label", "Im Terminal suchen");
  const searchCount = make("span", "term-search-count");
  searchCount.setAttribute("role", "status");
  const searchBar = make("div", "term-search");
  searchBar.setAttribute("role", "search");
  searchBar.hidden = true;
  searchBar.append(
    searchInput,
    searchCount,
    iconButton("previous", "Voriger Treffer", () => jump(-1), "Umschalt+Enter"),
    iconButton("next", "Nächster Treffer", () => jump(1), "Enter"),
    iconButton("close", "Suche schließen", () => closeSearch(), "Escape"),
  );

  const noticeText = make("span");
  noticeText.setAttribute("role", "status");
  const noticeRestart = button("Neu starten", "term-notice-button", () => restart());
  const noticeBar = make("div", "term-notice");
  noticeBar.append(noticeText, noticeRestart);

  const empty = make("p", "term-empty", "Wähle zuerst einen Projektordner.");
  const body = make("div", "term-body");
  body.append(empty);

  const endButton = iconButton("end", "Ans Ende springen", () => scrollToEnd());
  endButton.classList.add("term-end");
  endButton.hidden = true;

  const pasteTitle = make("strong");
  pasteTitle.id = "term-paste-title";
  const pastePreview = make("pre", "term-paste-preview");
  const pasteConfirm = button("Einfügen", "term-paste-confirm", () => answerPaste(true));
  const pasteCancel = button("Abbrechen", "term-paste-cancel", () => answerPaste(false));
  const pasteButtons = make("div", "term-paste-buttons");
  pasteButtons.append(pasteConfirm, pasteCancel);
  const pasteBox = make("div", "term-paste");
  pasteBox.setAttribute("role", "alertdialog");
  pasteBox.setAttribute("aria-labelledby", pasteTitle.id);
  pasteBox.hidden = true;
  pasteBox.append(pasteTitle, pastePreview, pasteButtons);

  // Knopf und Rückfrage liegen über dem Terminal und ändern seine Größe nicht. Im Quelltext stehen sie
  // davor, weil Tab im Terminal der Shell gehört und man danach nicht mehr zu ihnen käme.
  const stage = make("div", "term-stage");
  stage.append(endButton, pasteBox, body);
  const probe = make("span");
  probe.hidden = true;
  root.replaceChildren(head, searchBar, noticeBar, stage, probe);

  const sessions = new Set<Session>();
  let shown: Session | undefined;
  let shownPath: string | undefined;
  let uses = 0;

  let matches: Match[] = [];
  /** Der ausgewählte Treffer in `matches`, sonst -1. */
  let current = -1;
  /** Die Zeile des ausgewählten Treffers. Sie wandert mit, wenn oben Verlauf wegfällt. */
  let marked: { session: Session; line: IMarker } | undefined;
  /** Oberste Zeile, die beim nächsten Schub Ausgabe stehen bleiben soll, damit der Treffer sichtbar bleibt. */
  let held: IMarker | undefined;
  let searchTimer = 0;
  /** Das Terminal hat seit der letzten Suche eine andere Größe bekommen. */
  let rewrapped = false;

  // Nach einem Neuladen der Seite gehören die alten Shells niemandem mehr.
  const ready = invoke<string[] | null>("terminal_close_all", { listShells: true }).then(paths => {
    for (const path of paths ?? []) shells.add(new Option(folderName(path), path));
  }).catch((err) => console.error(err));

  // --- Farben ---

  /** xterm.js versteht keine CSS-Variablen, der Browser rechnet sie deshalb vorher aus. */
  function color(value: string): string {
    probe.style.color = value;
    return getComputedStyle(probe).color;
  }

  function theme(): ITheme {
    const names = ["bg", "text", "muted", "accent", "border", "danger"];
    const [bg, text, muted, accent, border, danger] = names.map((name) => color(`var(--${name})`));
    return {
      background: color("var(--code-bg, var(--bg))"),
      green: color("var(--success, light-dark(#166534, #86dfab))"),
      blue: color("var(--blue)"),
      yellow: color("var(--warning)"),
      cyan: color("light-dark(#086575, #66d9e8)"),
      magenta: color("light-dark(#843c90, #e1a3ed)"),
      foreground: text,
      cursor: accent,
      cursorAccent: bg,
      selectionBackground: color("color-mix(in srgb, var(--blue) 25%, var(--bg))"),
      red: danger,
      brightRed: danger,
      brightBlack: muted,
      scrollbarSliderBackground: border,
      scrollbarSliderHoverBackground: muted,
      scrollbarSliderActiveBackground: muted,
    };
  }

  window.addEventListener("codlero-theme", () => {
    const colors = theme();
    for (const { term } of sessions) term.options.theme = colors;
  });

  // --- Anzeige ---

  /** Alle Shells eines Projekts in der Reihenfolge ihrer Reiter. */
  const inProject = (path: string) =>
    [...sessions].filter((session) => samePath(session.path, path)).sort((a, b) => a.number - b.number);

  /** Die Shell, die in diesem Projekt zuletzt zu sehen war. */
  const find = (path: string): Session | undefined => inProject(path).sort((a, b) => b.used - a.used)[0];

  function renderTabs() {
    const own = shownPath ? inProject(shownPath) : [];
    for (const session of sessions) {
      const { root: tab, open, close } = session.tab;
      tab.hidden = !own.includes(session);
      tab.classList.toggle("term-active", session === shown);
      tab.classList.toggle("term-ended", session.state === "ended");
      const ended = session.state === "ended";
      open.title = ended ? "Diese Shell ist beendet" : open.textContent ?? "";
      open.setAttribute("aria-label", `${open.textContent}${ended ? ", beendet" : ""}`);
      if (session === shown) open.setAttribute("aria-current", "true");
      else open.removeAttribute("aria-current");
      close.hidden = false;
    }
  }

  function renderNotice() {
    const { text, error = false, restart = false } = shown?.notice ?? NO_NOTICE;
    noticeBar.hidden = !text;
    noticeBar.classList.toggle("term-error", error);
    noticeText.textContent = text;
    noticeRestart.hidden = !restart;
  }

  function say(session: Session, notice: Notice) {
    session.notice = notice;
    if (session === shown) renderNotice();
  }

  /** Gleicht ab, was von Bildschirm und Scrollposition der sichtbaren Shell abhängt. */
  function renderView() {
    const buffer = shown?.term.buffer.active;
    // Im alternativen Bildschirm zeichnet ein Programm, dessen Anzeige soll niemand löschen.
    clearButton.disabled = !buffer || buffer.type === "alternate";
    const atEnd = !buffer || buffer.viewportY >= buffer.baseY;
    if (atEnd && endButton === document.activeElement) shown?.term.focus();
    endButton.hidden = atEnd;
  }

  function scrollToEnd() {
    release();
    shown?.term.scrollToBottom();
    shown?.term.focus();
  }

  /**
   * Leert Anzeige und Verlauf, ohne der Shell etwas zu schicken. Windows rechnet weiter mit der alten
   * Cursorzeile. Die Eingabezeile bleibt deshalb auf ihrer Höhe, sonst landet die nächste Ausgabe daneben.
   */
  function clear() {
    if (!shown) return;
    const { term } = shown;
    // Der Rückruf kommt, sobald alle bisherige Ausgabe verarbeitet ist. Erst dann stimmt die Cursorzeile.
    term.write("", () => {
      const buffer = term.buffer.active;
      if (buffer.type === "alternate") return;
      if (shown?.term === term) unmark();
      const { cursorX, cursorY } = buffer;
      // Sonst folgt die Anzeige neuer Ausgabe nicht, wenn vorher nach oben gescrollt war.
      term.scrollToBottom();
      term.clear();
      if (cursorY) term.write(`\x1b[${cursorY}L\x1b[${cursorY + 1};${cursorX + 1}H`);
    });
    term.focus();
  }

  /** Passt das sichtbare Terminal an den Platz an. Die neue Größe meldet `onResize` weiter. */
  function resize() {
    if (!shown || root.hidden || !body.clientWidth || !body.clientHeight) return;
    for (const pane of sessions) if (!pane.screen.hidden) pane.fit.fit();
    // In einer schmalen Leiste rutscht der aktive Reiter sonst aus dem Blick.
    shown.tab.root.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  function show(session: Session | undefined) {
    const hadFocus = stage.contains(document.activeElement);
    if (session !== shown) unmark();
    shown = session;
    if (session) session.used = ++uses;
    body.style.flexDirection = session?.group.direction ?? "row";
    for (const other of sessions) {
      other.screen.hidden = other.group !== session?.group;
      other.screen.classList.toggle("term-current", other === session);
    }
    session?.events.focus();
    renderTabs();
    renderNotice();
    renderPaste();
    if (!session) closeSearch();
    resize();
    search(true);
    renderView();
    if (hadFocus) session?.term.focus();
  }

  /** Wechselt zu einem Projekt und zeigt dort die zuletzt benutzte Shell. */
  function select(path: string, run?: TerminalRun) {
    shownPath = path;
    title.hidden = empty.hidden = Boolean(path);
    project.textContent = folderName(path);
    project.title = path;
    searchButton.disabled = restartButton.disabled = addButton.disabled = !path;
    show(run ? start(path, freeNumber(path), run) : path ? (find(path) ?? start(path)) : undefined);
  }

  window.addEventListener("codlero:run-file", event => {
    const path = context.projectPath();
    const run = consumeRun(event, path);
    if (!run) return;
    root.hidden = false;
    closeSearch();
    select(path, run);
    shown?.term.focus();
  });

  // --- Suche ---

  function openSearch() {
    if (!shown) return;
    if (searchBar.hidden) {
      searchBar.hidden = false;
      searchButton.setAttribute("aria-expanded", "true");
      resize();
      search(true);
    }
    searchInput.focus();
    searchInput.select();
  }

  function closeSearch() {
    if (searchBar.hidden) return;
    searchBar.hidden = true;
    searchButton.setAttribute("aria-expanded", "false");
    clearTimeout(searchTimer);
    searchTimer = 0;
    // Ohne Markierung bricht Strg+C wieder ab, statt nur zu kopieren.
    unmark();
    matches = [];
    resize();
    shown?.term.focus();
  }

  function release() {
    held?.dispose();
    held = undefined;
  }

  function unmark() {
    release();
    marked?.line.dispose();
    // Eine geschlossene Shell gibt es nicht mehr, ihre Markierung auch nicht.
    if (marked && sessions.has(marked.session)) marked.session.term.clearSelection();
    marked = undefined;
    current = -1;
  }

  /** Wählt einen Treffer aus und holt ihn in den Blick, falls er nicht zu sehen ist. */
  function mark(index: number) {
    unmark();
    const match = matches[index];
    if (!shown || !match) return;
    const { term } = shown;
    const buffer = term.buffer.active;
    const markerAt = (row: number) => term.registerMarker(row - buffer.baseY - buffer.cursorY);
    current = index;
    marked = { session: shown, line: markerAt(match.row) };
    term.select(match.column, match.row, match.length);
    const last = match.row + Math.floor((match.column + match.length - 1) / term.cols);
    if (match.row < buffer.viewportY || last >= buffer.viewportY + term.rows) {
      term.scrollToLine(Math.max(0, match.row - Math.floor(term.rows / 3)));
    }
    // Am Ende folgt xterm.js neuer Ausgabe und schöbe den Treffer aus dem Bild.
    if (buffer.viewportY === buffer.baseY) held = markerAt(buffer.viewportY);
  }

  /** Sucht neu. Nur mit `select` wird ein Treffer ausgewählt, sonst bleibt alles stehen und es wird nur gezählt. */
  function search(select: boolean) {
    clearTimeout(searchTimer);
    searchTimer = 0;
    if (!shown || searchBar.hidden) return;
    const { term } = shown;
    const buffer = term.buffer.active;
    const row = marked?.line.line ?? -1;
    const place = row < 0 ? undefined : { row, column: matches[current].column };
    const before = { index: current, count: matches.length };
    matches = findMatches(buffer, searchInput.value, term.cols);
    const nearest = () => nearestMatch(matches, place ?? { row: buffer.viewportY, column: 0 });
    if (select) {
      mark(nearest());
    } else if (rewrapped && before.index >= 0) {
      // Beim Umbrechen verschieben sich die Treffer, ihre Reihenfolge bleibt aber gleich.
      mark(matches.length === before.count ? before.index : nearest());
    } else {
      const index = place ? matchAt(matches, place) : -1;
      if (index < 0) unmark();
      else current = index;
    }
    rewrapped = false;
    renderCount();
  }

  function searchLater() {
    if (searchBar.hidden || searchTimer) return;
    searchTimer = window.setTimeout(() => search(false), SEARCH_DELAY);
  }

  function jump(step: 1 | -1) {
    // Seit der letzten Suche kann sich der Puffer verschoben haben.
    search(false);
    if (current < 0) search(true);
    else mark(stepMatch(matches.length, current, step));
    renderCount();
  }

  function renderCount() {
    const empty = !searchInput.value;
    searchCount.textContent = empty ? "" : countLabel(matches.length, current);
    searchCount.classList.toggle("term-none", !empty && !matches.length);
  }

  /** Nach neuer Ausgabe. Beim ausgewählten Treffer bleibt die Anzeige stehen, statt nach unten zu laufen. */
  function outputArrived(session: Session) {
    if (session !== shown) return;
    const { term } = session;
    const { viewportY, baseY } = term.buffer.active;
    if (held && held.line >= 0 && held.line < viewportY && viewportY === baseY) {
      const { line } = held;
      release();
      term.scrollToLine(line);
    }
    renderView();
    searchLater();
  }

  // --- Shell ---

  /** Die kleinste Nummer, die im Projekt gerade frei ist. */
  function freeNumber(path: string): number {
    const taken = new Set(inProject(path).map(({ number }) => number));
    let number = 1;
    while (taken.has(number)) number++;
    return number;
  }

  function start(path: string, number = freeNumber(path), run?: TerminalRun,
    group: Group = { direction: "row" }, shell = shells.value): Session {
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: '"Cascadia Mono", Consolas, "DejaVu Sans Mono", monospace',
      fontSize: 13,
      // Hält die Farben der Programme auf hellem und dunklem Grund lesbar, etwa das Gelb von PowerShell.
      minimumContrastRatio: 4.5,
      scrollback: SCROLLBACK,
      theme: theme(),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    const screen = make("div", "term-screen");
    body.append(screen);
    term.open(screen);
    const name = `Terminal ${number}`;
    term.textarea?.setAttribute("aria-label", `${name}, Eingabe`);

    const tab = {
      root: make("div", "term-tab"),
      open: button(name, "term-tab-open", () => {
        show(session);
        session.term.focus();
      }),
      close: iconButton("close", `${name} beenden`, () => closeSession(session)),
    };
    tab.close.className = "term-tab-close";
    tab.root.append(tab.open, tab.close);
    const next = inProject(path).find((other) => other.number > number);
    tabs.insertBefore(tab.root, next?.tab.root ?? null);

    const id = crypto.randomUUID();
    const session: Session = {
      run, id, group, shell: shell || undefined,
      events: sessionEvents(path, id),
      path,
      number,
      used: 0,
      tab,
      term,
      fit,
      screen,
      state: "starting",
      notice: NO_NOTICE,
      input: "",
      size: "",
      sending: false,
    };
    sessions.add(session);
    linkFiles(term, path);
    tab.open.ondblclick = () => rename(session);
    const activate = () => {
      if (!screen.hidden && shown !== session && sessions.has(session)) show(session);
    };
    screen.addEventListener("pointerdown", activate, true);
    screen.addEventListener("focusin", activate);

    // Muss vor der ersten Ausgabe stehen: Windows wartet beim Start auf die Antwort zur Cursorposition.
    term.onData((data) => {
      if (session.state === "ended") return;
      // Wer weitertippt, will die Ausgabe wieder mitlaufen sehen.
      if (session === shown) release();
      session.input += data;
      void sync(session);
    });
    term.onResize(() => {
      void sync(session);
      if (session !== shown) return;
      // xterm.js hebt gleich danach die Markierung auf, deshalb erst später neu auswählen.
      rewrapped = true;
      searchLater();
    });
    term.onScroll(() => {
      if (session === shown) renderView();
    });
    term.onWriteParsed(() => outputArrived(session));
    term.buffer.onBufferChange(() => {
      if (session !== shown) return;
      // Der andere Bildschirm hat eigene Zeilen, dort gilt der alte Treffer nicht.
      unmark();
      renderView();
      searchLater();
    });
    term.attachCustomKeyEventHandler((event) => handleKey(session, event));
    // Strg+Mausrad zoomt die Oberfläche und ist nichts für das laufende Programm.
    term.attachCustomWheelEventHandler((event) => !event.ctrlKey);
    void launch(session);
    return session;
  }

  async function launch(session: Session) {
    const { id, path, term } = session;
    const output = new Channel<ArrayBuffer | { code: number | null }>();
    output.onmessage = (message) => {
      if (session.state === "ended") return;
      if (message instanceof ArrayBuffer) {
        const data = new Uint8Array(message);
        session.events.write(data);
        term.write(data);
        return;
      }
      session.events.close(message.code, true);
      end(session, { text: `${session.run?.path ?? "Die Shell"} wurde beendet${message.code ? ` (Code ${message.code})` : ""}.` });
    };
    try {
      await ready;
      if (!sessions.has(session)) return;
      if (session.run && path !== context.projectPath()) throw new Error("Projekt gewechselt. Start abgebrochen.");
      session.size = sizeOf(term);
      session.events.open(session.run?.path);
      if (shown === session) session.events.focus();
      await invoke("terminal_open", { id, shell: session.shell, projectPath: path, cols: term.cols, rows: term.rows, output, run: session.run });
    } catch (err) {
      session.events.close(null);
      if (session.state !== "ended") end(session, { text: String(err), error: true });
      return;
    }
    if (session.state === "ended") {
      // Während des Starts wurde schon neu gestartet, diese Shell will niemand mehr.
      stop(session);
      return;
    }
    session.state = "running";
    void sync(session);
  }

  /** Schickt Größe und Eingaben nacheinander, damit beim schnellen Tippen nichts die Reihenfolge verliert. */
  async function sync(session: Session) {
    if (session.sending) return;
    session.sending = true;
    const { id, term } = session;
    try {
      while (session.state === "running") {
        if (session.size !== sizeOf(term)) {
          session.size = sizeOf(term);
          await invoke("terminal_resize", { id, cols: term.cols, rows: term.rows });
        } else if (session.input) {
          const data = session.input;
          session.input = "";
          await invoke("terminal_write", { id, data });
        } else {
          break;
        }
      }
    } catch (err) {
      if (session.state === "running") say(session, { text: String(err), error: true });
    } finally {
      session.sending = false;
    }
  }

  function end(session: Session, notice: Notice) {
    session.state = "ended";
    session.term.options.disableStdin = true;
    session.term.options.cursorBlink = false;
    session.pasting = undefined;
    if (session === shown) renderPaste();
    say(session, { ...notice, restart: true });
    renderTabs();
  }

  function stop({ id }: Session) {
    invoke("terminal_close", { id }).catch((err) => console.error(err));
  }

  function remove(session: Session) {
    session.state = "ended";
    session.events.close(null);
    stop(session);
    sessions.delete(session);
    session.term.dispose();
    session.screen.remove();
    session.tab.root.remove();
  }

  function rename(session: Session) {
    const input = make("input", "term-name");
    const { open } = session.tab;
    if (open.hidden) return;
    input.value = open.textContent ?? "";
    input.maxLength = 48;
    input.setAttribute("aria-label", "Terminalname");
    open.hidden = true;
    open.before(input);
    input.onkeydown = event => {
      if (event.key === "Escape") input.value = "";
      else if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      input.blur();
      shown?.term.focus();
    };
    input.onblur = () => {
      if (input.value.trim()) open.textContent = input.value.trim();
      input.remove();
      open.hidden = false;
      renderTabs();
      resize();
    };
    input.focus();
    input.select();
  }

  function split(direction: Group["direction"]) {
    if (!shown || !shownPath) return;
    shown.group.direction = direction;
    show(start(shownPath, freeNumber(shownPath), undefined, shown.group));
    shown.term.focus();
  }

  function add() {
    if (!shownPath) return;
    show(start(shownPath));
    shown?.term.focus();
  }

  /** Beendet eine Shell samt Reiter. War sie zu sehen, kommt die davor benutzte nach vorn. */
  function closeSession(session: Session) {
    remove(session);
    if (session === shown && shownPath) {
      const remaining = find(shownPath);
      show(remaining);
      if (!remaining) {
        shownPath = undefined;
        toggle();
      }
    } else {
      renderTabs();
      resize();
    }
    shown?.term.focus();
  }

  /** Ersetzt die sichtbare Shell durch eine neue an derselben Stelle. */
  function restart() {
    if (!shownPath) return;
    const previous = shown;
    if (previous) remove(previous);
    const fresh = start(shownPath, previous?.number, undefined, previous?.group, previous?.shell ?? "");
    if (previous) fresh.tab.open.textContent = previous.tab.open.textContent;
    show(fresh);
    shown?.term.focus();
  }

  // --- Tasten und Zwischenablage ---

  /** Liefert `false`, wenn die Taste nicht an die Shell gehen soll. */
  function handleKey(session: Session, event: KeyboardEvent): boolean {
    if (event.type === "keydown" && event.key === "Escape" && !searchBar.hidden && !event.isComposing) {
      event.preventDefault();
      closeSearch();
      return false;
    }
    if (!event.ctrlKey || event.altKey || event.metaKey) return true;
    if (zoomKey(event)) return false;
    if (event.type !== "keydown") return true;
    const key = event.key.toLowerCase();
    if (key === "v") {
      event.preventDefault();
      if (!event.repeat) void paste(session);
      return false;
    }
    // Nach dem Kopieren ist die Auswahl weg. Eine gehaltene Taste würde sonst noch abbrechen.
    if (key === "c" && (event.repeat || session.term.hasSelection())) {
      event.preventDefault();
      if (!event.repeat) void copy(session);
      return false;
    }
    return true;
  }

  async function paste(session: Session) {
    let notice = NO_NOTICE;
    let text = "";
    try {
      text = await readText();
    } catch (err) {
      console.error(err);
      notice = { text: "Einfügen ging nicht. Liegt Text in der Zwischenablage?", error: true };
    }
    if (session.state === "ended") return;
    say(session, notice);
    if (!text) return;
    // Ohne bracketed paste ist jeder Umbruch für die Shell ein Enter.
    const asIs = session.term.modes.bracketedPasteMode;
    if (!asIs) text = withoutLastBreak(text);
    const ask = !asIs && countLines(text) > 1;
    session.pasting = ask ? text : undefined;
    if (!ask && text) session.term.paste(text);
    if (session !== shown) return;
    renderPaste();
    if (ask && root.contains(document.activeElement)) pasteCancel.focus();
  }

  /** Die Rückfrage gehört zu ihrer Shell. Nach einem Wechsel des Reiters wartet sie dort. */
  function renderPaste() {
    const text = shown?.pasting;
    const hadFocus = pasteBox.contains(document.activeElement);
    pasteBox.hidden = text === undefined;
    pasteTitle.textContent = text === undefined ? "" : `${countLines(text)} Zeilen in Terminal ${shown?.number} einfügen?`;
    pastePreview.textContent = text === undefined ? "" : previewText(text);
    if (hadFocus && pasteBox.hidden) shown?.term.focus();
  }

  function answerPaste(confirmed: boolean) {
    const text = shown?.pasting;
    if (!shown || text === undefined) return;
    shown.pasting = undefined;
    renderPaste();
    if (confirmed) shown.term.paste(text);
    shown.term.focus();
  }

  async function copy(session: Session) {
    const { term } = session;
    let notice = NO_NOTICE;
    try {
      await writeText(term.getSelection());
      term.clearSelection();
    } catch (err) {
      console.error(err);
      notice = { text: "Kopieren ging nicht. Bitte versuche es noch einmal.", error: true };
    }
    if (session.state !== "ended") say(session, notice);
  }

  // --- Bedienung ---

  /** Zeigt die Sitzung des aktuellen Projekts. Wird bei jedem Neuzeichnen aufgerufen. */
  function refresh() {
    if (root.hidden) return;
    const path = context.projectPath();
    if (path !== shownPath) select(path);
  }

  function toggle() {
    root.hidden = !root.hidden;
    if (root.hidden) {
      closeSearch();
      document.querySelector<HTMLElement>(".pane-active .message-input")?.focus();
      return;
    }
    refresh();
    resize();
    shown?.term.focus();
  }

  /**
   * Liest die letzten Zeilen für einen Agenten, auch bei geschlossenem Panel und nach dem Ende der Shell.
   * Gelesen wird das Terminal, das im Projekt zuletzt zu sehen war.
   * `null` heißt, für das Projekt wurde noch kein Terminal geöffnet. Startet nie eine Shell.
   */
  function read(projectPath: string, lines: number): string | null {
    const session = find(projectPath);
    if (!session) return null;
    const text = lastLines(session.term.buffer.active, lines);
    const count = inProject(projectPath).length;
    if (!text || count < 2) return text;
    return `[Terminal ${session.number}, zuletzt vom Nutzer angesehen. Offen sind ${count} Terminals.]\n${text}`;
  }

  // Die Capture-Phase kommt vor xterm.js, deshalb erreicht die Taste nie die Shell.
  window.addEventListener(
    "keydown",
    (event) => {
      if (!event.ctrlKey || event.altKey || event.metaKey || event.key.toLowerCase() !== "ö") return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) toggle();
    },
    true,
  );

  root.addEventListener(
    "keydown",
    (event) => {
      if (!event.ctrlKey || event.shiftKey || event.altKey || event.metaKey || event.key.toLowerCase() !== "f") return;
      // Im alternativen Bildschirm, etwa in einem Editor, gehört die Taste dem Programm.
      if (body.contains(event.target as Node) && shown?.term.buffer.active.type === "alternate") return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) openSearch();
    },
    true,
  );

  searchInput.addEventListener("input", () => search(true));
  searchBar.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Escape") closeSearch();
    else if (event.key === "Enter" && event.target === searchInput) jump(event.shiftKey ? -1 : 1);
    else return;
    event.preventDefault();
  });

  pasteBox.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    answerPaste(false);
  });

  // Ebenso hier: xterm.js schöbe sonst sein Eingabefeld für das Browsermenü unter die Maus.
  body.addEventListener(
    "contextmenu",
    (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (shown) void paste(shown);
    },
    true,
  );

  new ResizeObserver(resize).observe(body);
  // Beim Zoomen ändert sich auch die Größe der Zeichen. xterm.js misst sie erst nach diesem Ereignis neu.
  window.addEventListener("resize", () => requestAnimationFrame(resize));

  return { read, refresh, toggle };
}
