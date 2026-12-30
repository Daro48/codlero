type Monaco = typeof import("monaco-editor");
const current = () => document.documentElement.dataset.theme === "dark" ? "codlero-dark" : "codlero-light";
let observer: MutationObserver | undefined;
let users = 0;

export function observeTheme(monaco: Monaco) {
  if (!observer) {
    for (const dark of [false, true]) {
      monaco.editor.defineTheme(dark ? "codlero-dark" : "codlero-light", {
        base: dark ? "vs-dark" : "vs",
        inherit: true,
        rules: [],
        colors: {
          "editor.background": dark ? "#17181b" : "#ffffff",
          "editor.foreground": dark ? "#e6e7ea" : "#1a1c21",
          "editorLineNumber.foreground": dark ? "#a3a8b2" : "#5b616b",
          "editorCursor.foreground": dark ? "#ff7389" : "#c8102e",
          "editor.lineHighlightBackground": dark ? "#24262b" : "#f2f4f8",
          "editor.selectionBackground": dark ? "#86aef548" : "#2457b53a",
          focusBorder: dark ? "#86aef5" : "#2457b5",
        },
      });
    }
    observer = new MutationObserver(() => monaco.editor.setTheme(current()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  }
  users++;
  return {
    name: current(),
    dispose() {
      if (--users === 0) {
        observer?.disconnect();
        observer = undefined;
      }
    },
  };
}
