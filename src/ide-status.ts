type FileDetail = { projectPath: string; path: string };

export function createStatus(project: () => string, signal: AbortSignal) {
  const language = document.getElementById("ide-language")!;
  const position = document.getElementById("ide-position")!;
  const errors = document.getElementById("ide-errors")!;
  const counts = new Map<string, number>();
  let active = "";

  function listen<T extends FileDetail>(name: string, update: (detail: T) => void) {
    window.addEventListener(name, event => {
      const detail = (event as CustomEvent<T>).detail;
      if (detail && detail.projectPath === project()) update(detail);
    }, { signal });
  }

  function showCount() {
    errors.textContent = Array.from(counts.values()).reduce((a, b) => a + b, 0) + " Fehler";
  }

  function clearFile() {
    active = language.title = language.textContent = position.textContent = "";
  }

  listen<FileDetail & { language: string; line: number; column: number; dirty: boolean }>(
    "codlero:editor-active", file => {
      if (!file.path) return clearFile();
      active = language.title = file.path;
      language.textContent = (file.dirty ? "● " : "") + file.language;
      position.textContent = "Z. " + file.line + "  Sp. " + file.column;
    });
  listen<FileDetail>("codlero:file-saved", file => {
    if (active === file.path) language.textContent = language.textContent?.replace(/^● /, "") ?? "";
  });
  listen<FileDetail & { items: { severity: string }[] }>("codlero:diagnostics", file => {
    const n = file.items.filter(item => item.severity === "error").length;
    if (n) counts.set(file.path, n);
    else counts.delete(file.path);
    showCount();
  });
  listen<FileDetail & { kind: string; oldPath?: string }>("codlero:file-changed", file => {
    const removed = file.kind === "deleted" ? file.path : file.oldPath;
    if (!removed) return;
    const matches = (path: string) => path === removed || path.startsWith(removed + "/");
    for (const path of counts.keys()) if (matches(path)) counts.delete(path);
    if (matches(active)) clearFile();
    showCount();
  });
  return () => {
    counts.clear();
    clearFile();
    showCount();
  };
}
