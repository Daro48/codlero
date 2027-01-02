import type { editor } from "monaco-editor";
type Monaco = typeof import("monaco-editor");
let loading: Promise<Monaco> | undefined;

async function initialize() {
  const { getWorker } = await import("./editor-monaco-workers.ts");
  Object.assign(globalThis, { MonacoEnvironment: { getWorker } });
  const monaco = await import("monaco-editor");
  monaco.json.jsonDefaults.setDiagnosticsOptions({
    ...monaco.json.jsonDefaults.diagnosticsOptions,
    enableSchemaRequest: false,
  });
  return monaco;
}

export function getMonaco(): Promise<Monaco> {
  return loading ??= initialize().catch(error => {
    loading = undefined;
    throw error;
  });
}

// Letzte fokussierte Ansicht bleibt für Aktionen aus anderen Panels erreichbar.
const views = new Set<editor.IStandaloneCodeEditor>();
export function getActiveEditor(): editor.IStandaloneCodeEditor | null {
  return Array.from(views).at(-1) ?? null;
}

export function trackView(view: editor.IStandaloneCodeEditor) {
  const activate = () => {
    views.delete(view);
    views.add(view);
  };
  if (!views.size) activate();
  else {
    // Keep unfocused split views available when the active view closes.
    const active = getActiveEditor()!;
    views.add(view);
    views.delete(active);
    views.add(active);
  }
  const focus = view.onDidFocusEditorWidget(activate);
  const text = view.onDidFocusEditorText(activate);
  view.onDidDispose(() => {
    views.delete(view);
    focus.dispose();
    text.dispose();
  });
}
