/** Bereiche mit eigener Bedienung, dort greift die Seite nie ein. */
const PANELS = "#terminal-panel, #files-panel, #git-panel, #key-panel, #ide-editor, #ide-search, #ide-bottom, #ide-activity, #ide-status, .resizer";
const FIELDS = "input, textarea, [contenteditable]";
const CONTROLS = "button, select, summary, a[href]";
const MODIFIERS = ["Shift", "Control", "Alt", "AltGraph", "Meta"];

/**
 * Wo der Fokus liegt: auf der Seite selbst oder dem Verlauf, sonst im Composer, auf einem
 * Bedienelement (je nachdem, womit es den Fokus bekam) oder dort, wo die Tasten nichts angehen.
 */
export type Place = "page" | "composer" | "clicked" | "tabbed" | "elsewhere";

export type KeyPress = Pick<
  KeyboardEvent,
  "key" | "shiftKey" | "ctrlKey" | "altKey" | "metaKey" | "repeat" | "isComposing" | "defaultPrevented"
>;

/** Entscheidet, ob eine Taste den Chat sendet, ins Nachrichtenfeld gehört oder normal weiterläuft. */
export function decideKey(press: KeyPress, place: Place, canSend: boolean): "send" | "type" | null {
  if (press.defaultPrevented || press.isComposing || press.repeat) return null;
  if (press.ctrlKey || press.altKey || press.metaKey) return null;
  if (press.key === "Enter") {
    const sends = place === "page" || place === "composer" || place === "clicked";
    return sends && canSend && !press.shiftKey ? "send" : null;
  }
  // Benannte Tasten wie „Tab“ sind länger als ein Zeichen. Die Leertaste scrollt den Verlauf.
  const printable = [...press.key].length === 1 && press.key !== " ";
  return printable && place === "page" ? "type" : null;
}

/** Sendet den aktiven Chat mit Enter, auch wenn der Fokus gerade nicht im Nachrichtenfeld liegt. */
export function setupSendKeys(
  active: () => { composer: HTMLFormElement; message: HTMLTextAreaElement },
  canSend: () => boolean,
): void {
  let mouseLast = false;
  let focusedByMouse = false;
  /** Bekommt den Fokus von selbst zurück, sobald das Fenster wieder vorne ist. */
  let returning: Element | null = null;

  function placeOf(target: EventTarget | null): Place {
    if (!(target instanceof Element) || target === document.body || target === document.documentElement) return "page";
    // Das Nachrichtenfeld zählt als Eingabefeld, seine Tasten behandelt main.ts.
    if (target.closest(PANELS) || target.closest(FIELDS)) return "elsewhere";
    if (target.closest(CONTROLS)) return focusedByMouse ? "clicked" : "tabbed";
    if (target.matches(".chat-view")) return "page";
    return active().composer.contains(target) ? "composer" : "elsewhere";
  }

  // Die Capture-Phase kommt vor den Klicks und Tasten, die den Fokus erst versetzen.
  document.addEventListener(
    "pointerdown",
    (event) => {
      mouseLast = true;
      // Wer schon den Fokus hat, bekommt beim Anklicken kein focusin mehr.
      if (document.activeElement?.contains(event.target as Node)) focusedByMouse = true;
    },
    true,
  );
  document.addEventListener(
    "keydown",
    ({ key }) => {
      if (!MODIFIERS.includes(key)) mouseLast = false;
    },
    true,
  );
  document.addEventListener("focusin", ({ target }) => {
    if (target !== returning) focusedByMouse = mouseLast;
    returning = null;
  });
  window.addEventListener("blur", () => (returning = document.activeElement));

  document.addEventListener("keydown", (event) => {
    const place = placeOf(event.target);
    const action = decideKey(event, place, canSend());
    const { composer, message } = active();
    if (action === "send") {
      event.preventDefault();
      // Bleibt die Taste liegen, würden ihre Wiederholungen sonst den Knopf auslösen.
      if (place === "clicked") message.focus();
      composer.requestSubmit();
    } else if (action === "type") {
      // Das Zeichen selbst kommt erst nach dem keydown an, also schon im neuen Feld.
      message.focus();
    }
  });
}
