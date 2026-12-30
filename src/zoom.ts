import { getCurrentWebview } from "@tauri-apps/api/webview";
import "./zoom.css";
import { ZOOM_STEPS, createWheelSteps, createZoomQueue, savedZoom, zoomKey } from "./zoom-steps.ts";

const ZOOM_STORAGE = "codlero.zoom";
/** So lange bleibt die Anzeige nach dem letzten Schritt stehen, in Millisekunden. */
const NOTE_TIME = 1200;

const zoomOut = document.getElementById("zoom-out");
const zoomReset = document.getElementById("zoom-reset");
const zoomIn = document.getElementById("zoom-in");

/** Als Popover liegt die Anzeige auch über einem offenen Bilddialog. */
const note = document.createElement("div");
note.className = "zoom-note";
note.popover = "manual";
note.setAttribute("role", "status");
document.body.append(note);

let noteTimer: number | undefined;
/** Beim Start wird nur der gespeicherte Zoom angewendet, dann bleibt die Anzeige weg. */
let started = false;

/** Mit geschütztem Leerzeichen, damit Zahl und Zeichen zusammenbleiben. */
const label = (percent: number) => `${percent}\u00a0%`;

function showNote(percent: number) {
  note.textContent = label(percent);
  // Nur neu geöffnet kommt sie über Dialoge, die inzwischen aufgegangen sind.
  note.hidePopover();
  note.showPopover();
  note.classList.add("zoom-note-visible");
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => note.classList.remove("zoom-note-visible"), NOTE_TIME);
}

function showButtons(percent: number) {
  if (zoomReset) {
    zoomReset.textContent = label(percent);
    zoomReset.setAttribute("aria-label", `${label(percent)}, auf 100\u00a0% zurücksetzen`);
  }
  // Mit disabled ginge an der Grenze der Tastaturfokus verloren.
  zoomOut?.setAttribute("aria-disabled", String(percent === ZOOM_STEPS[0]));
  zoomIn?.setAttribute("aria-disabled", String(percent === ZOOM_STEPS.at(-1)));
}

// Der Zoom des WebViews und nicht der aus CSS, sonst trifft die Maus im Terminal die falsche Stelle.
const zoom = createZoomQueue({
  apply: async (percent) => getCurrentWebview().setZoom(percent / 100),
  onApplied: (percent) => {
    localStorage.setItem(ZOOM_STORAGE, String(percent));
    showButtons(percent);
    if (started) showNote(percent);
  },
  onError: (err) => console.error(err),
});

zoomOut?.addEventListener("click", () => void zoom.step("out"));
zoomReset?.addEventListener("click", () => void zoom.step("reset"));
zoomIn?.addEventListener("click", () => void zoom.step("in"));
// Ein Klick auf die Knöpfe lässt den Fokus im Nachrichtenfeld oder im Terminal.
document.getElementById("zoom")?.addEventListener("mousedown", (event) => event.preventDefault());

// Am window und in der Capture-Phase, damit es auch im Terminal und bei offenem Bilddialog wirkt.
window.addEventListener(
  "keydown",
  (event) => {
    const action = zoomKey(event);
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    void zoom.step(action);
  },
  true,
);

const wheelSteps = createWheelSteps();
window.addEventListener(
  "wheel",
  (event) => {
    if (!event.ctrlKey || event.altKey || event.metaKey) return;
    event.preventDefault();
    event.stopPropagation();
    // Gezoomt meldet der Browser für dieselbe Bewegung weniger Pixel, das gleicht der Faktor aus.
    const action = wheelSteps(event.deltaY * window.devicePixelRatio, event.timeStamp);
    if (action) void zoom.step(action);
  },
  { capture: true, passive: false },
);

void zoom.request(savedZoom(localStorage.getItem(ZOOM_STORAGE))).then(() => (started = true));
