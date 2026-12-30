export type EditorDocumentKey = { projectPath: string; path: string };

export function absolutePath({ projectPath, path }: EditorDocumentKey): string {
  const root = projectPath.replaceAll("\\", "/").replace(/^\/\/\?\/UNC\//i, "//").replace(/^\/\/\?\//, "");
  const relative = path.replaceAll("\\", "/");
  if (!/^(?:\/|[a-z]:\/)/i.test(root) || /^(?:\/|[a-z]:)/i.test(relative) || (root + path).includes("\0")) {
    throw new Error("Absoluter Projektpfad und relativer Dateipfad erforderlich");
  }
  const prefix = root.match(/^(?:\/\/[^/]+\/[^/]+|[a-z]:)/i)?.[0].toLowerCase() ?? "";
  const parts: string[] = [];
  function append(value: string) {
    const floor = parts.length;
    for (const part of value.split("/")) {
      if (!part || part === ".") continue;
      if (part === "..") {
        if (parts.length === floor) throw new Error("Pfad außerhalb des Projekts");
        parts.pop();
      } else parts.push(part);
    }
    return parts.length > floor;
  }
  append(root.slice(prefix.length));
  if (!append(relative)) throw new Error("Dateiname fehlt");
  return prefix + "/" + parts.join("/");
}

type Language = { id: string; extensions?: string[]; filenames?: string[] };
export function languageFor(path: string, languages: Language[]) {
  const name = path.split("/").at(-1)!.toLowerCase();
  const exact = languages.find(l => l.filenames?.some(f => f.toLowerCase() === name));
  if (exact) return exact.id;
  if (/\.[cm]?[jt]sx?$/.test(name)) return /\.[cm]?tsx?$/.test(name) ? "typescript" : "javascript";
  if (name.endsWith(".jsonc")) return "json";
  let best = "";
  let id: string | undefined;
  for (const lang of languages) {
    for (const ext of lang.extensions ?? []) {
      if (ext.length > best.length && name.endsWith(ext.toLowerCase())) {
        best = ext;
        id = lang.id;
      }
    }
  }
  return id; // Monaco erkennt zusätzlich Dateimuster und Shebangs.
}

type Resource = { dispose(): void; isDisposed(): boolean; isAttachedToEditor(): boolean };
export class ModelPool<T extends Resource> {
  private entries = new Map<string, { model: T; count: number; owned: boolean }>();

  acquire(uri: string, existing: T | null, create: () => T): T {
    let entry = this.entries.get(uri);
    if (!entry || entry.model.isDisposed()) {
      entry = { model: existing ?? create(), count: 0, owned: !existing };
      this.entries.set(uri, entry);
    }
    entry.count++;
    return entry.model;
  }

  release(uri: string, model: T) {
    const entry = this.entries.get(uri);
    if (!entry || entry.model !== model) return;
    if (entry.count === 1 && entry.owned && !model.isDisposed() && model.isAttachedToEditor()) {
      throw new Error("Vor der letzten Freigabe alle Editoransichten trennen");
    }
    if (--entry.count) return;
    this.entries.delete(uri);
    if (entry.owned && !model.isDisposed()) model.dispose();
  }
}
