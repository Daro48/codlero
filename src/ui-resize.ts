import { windowStorage as localStorage } from "./window-storage.ts";
const SIZE_STORAGE = "codlero.size.";
const KEY_STEP = 16;

type Edge = "left" | "right" | "top";

/** Pfeiltaste, die den Bereich an dieser Kante größer oder kleiner macht. */
const KEYS: Record<Edge, { grow: string; shrink: string }> = {
  left: { grow: "ArrowLeft", shrink: "ArrowRight" },
  right: { grow: "ArrowRight", shrink: "ArrowLeft" },
  top: { grow: "ArrowUp", shrink: "ArrowDown" },
};

/**
 * Baut einen Griff, mit dem sich `target` an einer Kante größer und kleiner ziehen lässt.
 * Die Größe landet als `--size` am Bereich, die Grenzen dafür stehen im CSS.
 */
export function createResizer(target: HTMLElement, { edge, name, label }: { edge: Edge; name: string; label: string }) {
  const storage = SIZE_STORAGE + name;
  // Der Explorer sitzt links, sein Griff zeigt zur Arbeitsfläche.
  if (target.id === "files-panel") edge = "right";
  const vertical = edge === "top";
  const handle = document.createElement("div");
  handle.className = `resizer resizer-${edge}`;
  handle.tabIndex = 0;
  handle.title = "Ziehen ändert die Größe, Doppelklick setzt sie zurück";
  handle.setAttribute("role", "separator");
  handle.setAttribute("aria-orientation", vertical ? "horizontal" : "vertical");
  handle.setAttribute("aria-label", label);

  const measure = () => {
    const { width, height } = target.getBoundingClientRect();
    return Math.round(vertical ? height : width);
  };
  const resize = (size: number) => target.style.setProperty("--size", `${Math.round(size)}px`);

  /** Merkt sich die sichtbare Größe. Weiter als bis zur Grenze gezogen zählt nicht. */
  function keep() {
    const size = measure();
    if (!size) return;
    resize(size);
    localStorage.setItem(storage, String(size));
  }

  const saved = Number(localStorage.getItem(storage));
  if (saved > 0) resize(saved);

  let drag: { pointer: number; from: number; size: number; moved: boolean } | undefined;
  const position = (event: PointerEvent) => (vertical ? event.clientY : event.clientX);

  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    handle.setPointerCapture(event.pointerId);
    drag = { pointer: event.pointerId, from: position(event), size: measure(), moved: false };
  });
  // Sonst markiert das Ziehen Text, und das Terminal verliert den Fokus.
  handle.addEventListener("mousedown", (event) => event.preventDefault());
  handle.addEventListener("pointermove", (event) => {
    if (drag?.pointer !== event.pointerId) return;
    const distance = position(event) - drag.from;
    if (!distance && !drag.moved) return;
    drag.moved = true;
    resize(Math.max(0, drag.size + (edge === "right" ? distance : -distance)));
  });
  // Kommt nach dem Loslassen und auch, wenn das Ziehen von außen abgebrochen wird.
  handle.addEventListener("lostpointercapture", () => {
    if (drag?.moved) keep();
    drag = undefined;
  });
  handle.addEventListener("dblclick", () => {
    target.style.removeProperty("--size");
    localStorage.removeItem(storage);
  });
  handle.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const { grow, shrink } = KEYS[edge];
    if (event.key !== grow && event.key !== shrink) return;
    event.preventDefault();
    resize(measure() + (event.key === grow ? KEY_STEP : -KEY_STEP));
    keep();
  });

  new ResizeObserver(() => {
    const size = measure();
    if (!size) return;
    const space = vertical ? window.innerHeight : window.innerWidth;
    handle.setAttribute("aria-valuenow", String(Math.min(100, Math.round((size / space) * 100))));
    handle.setAttribute("aria-valuetext", `${size} Pixel`);
  }).observe(target);
  return handle;
}
