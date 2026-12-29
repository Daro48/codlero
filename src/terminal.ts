/// <reference types="vite/client" />
import { Channel, invoke } from "@tauri-apps/api/core";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { FitAddon } from "@xterm/addon-fit";
import { type ITheme, Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import "./terminal.css";
import { samePath } from "./chat.ts";
import { lastLines } from "./terminal-text.ts";
import { button, make } from "./view.ts";

type Notice = { text: string; error?: boolean; restart?: boolean };

/** Eine Shell mit ihrer Anzeige. Sie läuft weiter, auch wenn gerade eine andere oder ein anderes Projekt offen ist. */
type Session = {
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
  /** Eingaben, die noch nicht bei der Shell sind. */
  input: string;
  /** Größe, die das Backend zuletzt bekommen hat. */
  size: string;
  sending: boolean;
};

const SCROLLBACK = 5000;
const NO_NOTICE: Notice = { text: "" };

const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? "";
const sizeOf = ({ cols, rows }: Terminal) => `${cols}x${rows}`;

export function createTerminalPanel(root: HTMLElement, context: { projectPath: () => string }) {
  const project = make("span", "term-project");
  const restartButton = button("Neu starten", "term-button", () => restart());
  const closeButton = button("×", "term-button", () => toggle());
  closeButton.title = "Terminal schließen (Strg+Ö)";
  closeButton.setAttribute("aria-label", "Terminal schließen");
  const title = make("strong", "", "Terminal");
  const tabs = make("div", "term-tabs");
  tabs.setAttribute("role", "group");
  tabs.setAttribute("aria-label", "Offene Terminals");
  const addButton = button("+", "term-button", () => add());
  addButton.title = "Weiteres Terminal öffnen";
  addButton.setAttribute("aria-label", "Weiteres Terminal öffnen");
  const head = make("div", "term-head");
  head.append(title, tabs, addButton, project, restartButton, closeButton);

  const noticeText = make("span");
  noticeText.setAttribute("role", "status");
  const noticeRestart = button("Neu starten", "term-button", () => restart());
  const noticeBar = make("div", "term-notice");
  noticeBar.append(noticeText, noticeRestart);

  const empty = make("p", "term-empty", "Wähle zuerst einen Projektordner.");
  const body = make("div", "term-body");
  body.append(empty);
  const probe = make("span");
  probe.hidden = true;
  root.replaceChildren(head, noticeBar, body, probe);

  const sessions = new Set<Session>();
  let shown: Session | undefined;
  let shownPath: string | undefined;
  let uses = 0;

  // Nach einem Neuladen der Seite gehören die alten Shells niemandem mehr.
  const ready = invoke("terminal_close_all").catch((err) => console.error(err));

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
      background: bg,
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
      open.title = session.state === "ended" ? "Diese Shell ist beendet" : "";
      if (session === shown) open.setAttribute("aria-current", "true");
      else open.removeAttribute("aria-current");
      // Das letzte bleibt, zum Ausblenden gibt es den Knopf ganz rechts.
      close.hidden = own.length < 2;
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

  /** Passt das sichtbare Terminal an den Platz an. Die neue Größe meldet `onResize` weiter. */
  function resize() {
    if (!shown || root.hidden || !body.clientWidth || !body.clientHeight) return;
    shown.fit.fit();
    // In einer schmalen Leiste rutscht der aktive Reiter sonst aus dem Blick.
    shown.tab.root.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  function show(session: Session | undefined) {
    const hadFocus = body.contains(document.activeElement);
    shown = session;
    if (session) session.used = ++uses;
    for (const other of sessions) other.screen.hidden = other !== session;
    renderTabs();
    renderNotice();
    resize();
    if (hadFocus) session?.term.focus();
  }

  /** Wechselt zu einem Projekt und zeigt dort die zuletzt benutzte Shell. */
  function select(path: string) {
    shownPath = path;
    title.hidden = empty.hidden = Boolean(path);
    project.textContent = folderName(path);
    project.title = path;
    restartButton.disabled = addButton.disabled = !path;
    show(path ? (find(path) ?? start(path)) : undefined);
  }

  // --- Shell ---

  /** Die kleinste Nummer, die im Projekt gerade frei ist. */
  function freeNumber(path: string): number {
    const taken = new Set(inProject(path).map(({ number }) => number));
    let number = 1;
    while (taken.has(number)) number++;
    return number;
  }

  function start(path: string, number = freeNumber(path)): Session {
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
      close: button("×", "term-tab-close", () => closeSession(session)),
    };
    tab.close.title = `${name} beenden`;
    tab.close.setAttribute("aria-label", `${name} beenden`);
    tab.root.append(tab.open, tab.close);
    const next = inProject(path).find((other) => other.number > number);
    tabs.insertBefore(tab.root, next?.tab.root ?? null);

    const session: Session = {
      id: crypto.randomUUID(),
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

    // Muss vor der ersten Ausgabe stehen: Windows wartet beim Start auf die Antwort zur Cursorposition.
    term.onData((data) => {
      if (session.state === "ended") return;
      session.input += data;
      void sync(session);
    });
    term.onResize(() => void sync(session));
    term.attachCustomKeyEventHandler((event) => handleKey(session, event));
    void launch(session);
    return session;
  }

  async function launch(session: Session) {
    const { id, path, term } = session;
    const output = new Channel<ArrayBuffer | { code: number | null }>();
    output.onmessage = (message) => {
      if (session.state === "ended") return;
      if (message instanceof ArrayBuffer) term.write(new Uint8Array(message));
      else end(session, { text: `Die Shell wurde beendet${message.code ? ` (Code ${message.code})` : ""}.` });
    };
    try {
      await ready;
      session.size = sizeOf(term);
      await invoke("terminal_open", { id, projectPath: path, cols: term.cols, rows: term.rows, output });
    } catch (err) {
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
    say(session, { ...notice, restart: true });
    renderTabs();
  }

  function stop({ id }: Session) {
    invoke("terminal_close", { id }).catch((err) => console.error(err));
  }

  function remove(session: Session) {
    session.state = "ended";
    stop(session);
    sessions.delete(session);
    session.term.dispose();
    session.screen.remove();
    session.tab.root.remove();
  }

  function add() {
    if (!shownPath) return;
    show(start(shownPath));
    shown?.term.focus();
  }

  /** Beendet eine Shell samt Reiter. War sie zu sehen, kommt die davor benutzte nach vorn. */
  function closeSession(session: Session) {
    remove(session);
    if (session === shown && shownPath) select(shownPath);
    else renderTabs();
    shown?.term.focus();
  }

  /** Ersetzt die sichtbare Shell durch eine neue an derselben Stelle. */
  function restart() {
    if (!shownPath) return;
    const number = shown?.number;
    if (shown) remove(shown);
    show(start(shownPath, number));
    shown?.term.focus();
  }

  // --- Tasten und Zwischenablage ---

  /** Liefert `false`, wenn die Taste nicht an die Shell gehen soll. */
  function handleKey(session: Session, event: KeyboardEvent): boolean {
    if (event.type !== "keydown" || !event.ctrlKey || event.altKey || event.metaKey) return true;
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
    if (text) session.term.paste(text);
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
      document.querySelector<HTMLElement>(".pane-active .message-input")?.focus();
      return;
    }
    refresh();
    if (shown?.state === "ended") restart();
    else shown?.term.focus();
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

  return { read, refresh, toggle };
}
