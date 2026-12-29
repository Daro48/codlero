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

/** Eine Shell mit ihrer Anzeige. Sie läuft weiter, auch wenn gerade ein anderes Projekt offen ist. */
type Session = {
  id: string;
  path: string;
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
  const head = make("div", "term-head");
  head.append(make("strong", "", "Terminal"), project, restartButton, closeButton);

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

  const sessions = new Map<string, Session>();
  let shown: Session | undefined;
  let shownPath: string | undefined;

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
    for (const { term } of sessions.values()) term.options.theme = colors;
  });

  // --- Anzeige ---

  const find = (path: string) => [...sessions.values()].find((session) => samePath(session.path, path));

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
  }

  function select(path: string) {
    const hadFocus = body.contains(document.activeElement);
    shownPath = path;
    shown = path ? (find(path) ?? start(path)) : undefined;
    for (const session of sessions.values()) session.screen.hidden = session !== shown;
    empty.hidden = Boolean(path);
    project.textContent = folderName(path);
    project.title = path;
    restartButton.disabled = !path;
    renderNotice();
    resize();
    if (hadFocus) shown?.term.focus();
  }

  // --- Shell ---

  function start(path: string): Session {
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
    term.textarea?.setAttribute("aria-label", "Terminaleingabe");

    const session: Session = {
      id: crypto.randomUUID(),
      path,
      term,
      fit,
      screen,
      state: "starting",
      notice: NO_NOTICE,
      input: "",
      size: "",
      sending: false,
    };
    sessions.set(path, session);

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
  }

  function stop({ id }: Session) {
    invoke("terminal_close", { id }).catch((err) => console.error(err));
  }

  function restart() {
    if (!shownPath) return;
    if (shown) {
      shown.state = "ended";
      stop(shown);
      sessions.delete(shown.path);
      shown.term.dispose();
      shown.screen.remove();
    }
    select(shownPath);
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
      document.getElementById("message")?.focus();
      return;
    }
    refresh();
    if (shown?.state === "ended") restart();
    else shown?.term.focus();
  }

  /**
   * Liest die letzten Zeilen für einen Agenten, auch bei geschlossenem Panel und nach dem Ende der Shell.
   * `null` heißt, für das Projekt wurde noch kein Terminal geöffnet. Startet nie eine Shell.
   */
  function read(projectPath: string, lines: number): string | null {
    const session = find(projectPath);
    return session ? lastLines(session.term.buffer.active, lines) : null;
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
