// Läuft vor dem ersten Zeichnen, damit die App im dunklen Modus nicht weiß aufblitzt.
// Eigene Datei, weil die CSP Skripte direkt in der Seite verbietet. Umgeschaltet wird in src/theme.ts.
document.documentElement.dataset.theme = localStorage.getItem("codlero.theme") === "dark" ? "dark" : "light";
