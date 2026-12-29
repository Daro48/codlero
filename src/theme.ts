import { getCurrentWindow } from "@tauri-apps/api/window";

type Theme = "light" | "dark";

/** Dieselbe Ablage liest public/theme-start.js vor dem ersten Zeichnen. */
const THEME_STORAGE = "codlero.theme";

/** Der Knopf nennt das Aussehen, zu dem er wechselt. */
const BUTTON: Record<Theme, { label: string; name: string; title: string }> = {
  light: { label: "Dunkel", name: "Dunkel einschalten, gerade ist es hell", title: "Zum dunklen Modus wechseln" },
  dark: { label: "Hell", name: "Hell einschalten, gerade ist es dunkel", title: "Zum hellen Modus wechseln" },
};

const page = document.documentElement;
const themeButton = document.getElementById("theme-button");

/** Die Titelleiste zeichnet Windows. Klappt das nicht, bleibt sie, wie sie ist. */
async function paintTitleBar(theme: Theme) {
  try {
    await getCurrentWindow().setTheme(theme);
  } catch (err) {
    console.error(err);
  }
}

function show(theme: Theme) {
  page.dataset.theme = theme;
  if (themeButton) {
    const { label, name, title } = BUTTON[theme];
    themeButton.querySelector(".label")!.textContent = label;
    themeButton.setAttribute("aria-label", name);
    themeButton.title = title;
  }
  void paintTitleBar(theme);
}

themeButton?.addEventListener("click", () => {
  const theme: Theme = page.dataset.theme === "dark" ? "light" : "dark";
  localStorage.setItem(THEME_STORAGE, theme);
  show(theme);
  // Das Terminal rechnet seine Farben aus den Variablen aus und muss sie jetzt neu lesen.
  window.dispatchEvent(new Event("codlero-theme"));
});

// Ohne gespeicherte Wahl bleibt die App hell.
show(localStorage.getItem(THEME_STORAGE) === "dark" ? "dark" : "light");
