import type { editor } from "monaco-editor";
import { getMonaco, trackView } from "./editor-monaco-runtime.ts";
import { absolutePath, languageFor, ModelPool, type EditorDocumentKey } from "./editor-monaco-models.ts";
import { observeTheme } from "./editor-theme.ts";

export type { EditorDocumentKey };
type Model = editor.ITextModel;
type ViewState = editor.ICodeEditorViewState;
export interface EditorEngine {
  readonly monaco: typeof import("monaco-editor");
  readonly editor: editor.IStandaloneCodeEditor;
  acquireModel(key: EditorDocumentKey, text: string): Model;
  releaseModel(model: Model): void;
  showModel(model: Model | null, state?: ViewState | null): void;
  saveViewState(): ViewState | null;
  reveal(line: number, column?: number): void;
  focus(): void;
  layout(): void;
  dispose(): void;
}

const pool = new ModelPool<Model>();
export async function createEditorEngine(root: HTMLElement): Promise<EditorEngine> {
  const monaco = await getMonaco();
  const theme = observeTheme(monaco);
  let view: editor.IStandaloneCodeEditor;
  try {
    view = monaco.editor.create(root, {
      model: null, theme: theme.name, autoDetectHighContrast: false,
      ariaLabel: "Code-Editor", automaticLayout: false,
      lineNumbers: "on", folding: true, detectIndentation: true, tabSize: 2,
      autoIndent: "full", autoClosingBrackets: "languageDefined",
      bracketPairColorization: { enabled: true }, guides: { indentation: true },
      minimap: { enabled: true }, multiCursorModifier: "alt",
      quickSuggestions: true, suggestOnTriggerCharacters: true,
      scrollBeyondLastLine: false,
    });
  } catch (error) {
    theme.dispose();
    throw error;
  }
  trackView(view);
  let disposed = false;
  function layout() {
    if (!disposed && root.clientWidth && root.clientHeight) view.layout();
  }
  const resize = new ResizeObserver(layout);
  resize.observe(root);
  window.addEventListener("resize", layout);
  view.onDidDispose(() => {
    disposed = true;
    resize.disconnect();
    window.removeEventListener("resize", layout);
    theme.dispose();
  });

  return {
    monaco, editor: view, layout,
    acquireModel(key, text) {
      const path = absolutePath(key);
      const uri = monaco.Uri.file(path);
      return pool.acquire(uri.toString(), monaco.editor.getModel(uri), () =>
        monaco.editor.createModel(text, languageFor(path, monaco.languages.getLanguages()), uri));
    },
    releaseModel(model) {
      pool.release(model.uri.toString(), model);
    },
    showModel(model, state) {
      view.setModel(model);
      if (model && state) view.restoreViewState(state);
      layout();
    },
    saveViewState: () => view.saveViewState(),
    reveal(line, column = 1) {
      const position = view.getModel()?.validatePosition({ lineNumber: line, column });
      if (!position) return;
      view.setPosition(position);
      view.revealPositionInCenterIfOutsideViewport(position);
    },
    focus: () => view.focus(),
    dispose() {
      if (disposed) return;
      view.setModel(null);
      view.dispose();
    },
  };
}
