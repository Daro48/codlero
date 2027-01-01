import { windowStorage as localStorage } from "./window-storage.ts";
const SIDEBAR_STORAGE = "codlero.sidebar";

/**
 * Hält einen Knopf auf dem Stand seines Bereichs. Die Bereiche schließen sich auch selbst,
 * deshalb zählt nur ihr hidden-Attribut und nicht der letzte Klick.
 */
export function followPanel(root: HTMLElement, button: HTMLElement, state: "aria-pressed" | "aria-expanded") {
  const show = () => button.setAttribute(state, String(!root.hidden));
  new MutationObserver(() => {
    show();
    // Sonst ginge der Fokus mit dem geschlossenen Bereich verloren.
    if (root.hidden && root.contains(document.activeElement)) button.focus();
  }).observe(root, { attributes: true, attributeFilter: ["hidden"] });
  show();
}

/** Klappt die Seitenleiste ein und aus und merkt sich das. */
export function setupSidebar(sidebar: HTMLElement, button: HTMLElement) {
  const saved = localStorage.getItem(SIDEBAR_STORAGE);
  sidebar.hidden = saved === "hidden" || (saved === null && window.innerWidth <= 760);
  followPanel(sidebar, button, "aria-expanded");
  button.addEventListener("click", () => {
    sidebar.hidden = !sidebar.hidden;
    localStorage.setItem(SIDEBAR_STORAGE, sidebar.hidden ? "hidden" : "visible");
  });
}
