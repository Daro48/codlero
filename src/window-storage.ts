import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "@tauri-apps/api/core";

// Das Hauptfenster behält die bisherige dauerhafte Sitzung. Weitere
// Webviews behalten ihre eigene Auswahl auch beim Neuladen.
export const windowStorage = isTauri() && getCurrentWindow().label !== "main"
  ? window.sessionStorage
  : window.localStorage;
