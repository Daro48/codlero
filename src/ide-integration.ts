/// <reference types="vite/client" />
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { createFilesPanel } from "./files.ts";
import { byId, setupIdeLayout } from "./ide-layout.ts";
import { createStatus } from "./ide-status.ts";
import { bindIdeKeys } from "./ide-keys.ts";

// Getrennte Aufrufe erhalten die Reihenfolge auch bei teilweise vorhandenen Modulen.
const chatStyles = import.meta.glob("./chat-ui.css", { eager: true });
document.documentElement.classList.toggle("ide-basic-chat", !Object.keys(chatStyles).length);
import.meta.glob("./agent-ui.css", { eager: true });
import.meta.glob("./settings-ui.css", { eager: true });

type Context = { projectPath(): string };
type Module = { refresh(): unknown; dispose(): unknown };
type Editor = Module & { layout(): void; save(): unknown; saveAll(): unknown };
type Search = Module & { open(replace?: boolean): void };
type Factory<T> = (root: HTMLElement, context: Context) => T;

// Vite ermittelt die tatsächlich mitgelieferten Module beim Build.
const modules = import.meta.glob<{
  createEditor?: Factory<Editor>;
  createProjectSearch?: Factory<Search>;
  createLanguageService?: (context: Context) => Module;
  createProblemsPanel?: Factory<Module>;
}>(["./editor.ts", "./project-search.ts", "./language-service.ts", "./problems.ts"], { eager: true });

function run<T>(action: () => T) {
  try {
    const value = action();
    if (value instanceof Promise) void value.catch(console.error);
    return value;
  } catch (error) {
    console.error(error);
  }
}

function guardClose(signal: AbortSignal) {
  let pending = false;
  let release: (() => void) | undefined;
  // Ohne native Schließberechtigung kann nur das Fensterkreuz den Vorgang beenden.
  // Bis dahin verhindert der modale Dialog weitere Änderungen am geprüften Stand.
  async function finish() {
    try {
      await getCurrentWindow().destroy();
    } catch (error) {
      console.error(error);
      if (signal.aborted || !release) return;
      const dialog = document.createElement("dialog");
      const back = document.createElement("button");
      back.textContent = "Weiterarbeiten";
      back.addEventListener("click", () => dialog.close());
      dialog.append("Bitte das Fenster erneut über das Fensterkreuz schließen. ", back);
      document.body.append(dialog);
      dialog.addEventListener("close", () => {
        dialog.remove();
        if (!signal.aborted) guardClose(signal);
      }, { once: true });
      dialog.showModal();
      signal.removeEventListener("abort", release);
      release();
    }
  }
  void getCurrentWindow().onCloseRequested(event => {
    event.preventDefault();
    if (pending) return;
    pending = true;
    const checks: Promise<boolean>[] = [];
    window.dispatchEvent(new CustomEvent("codlero:editor-before-close", {
      detail: { waitUntil: (result: Promise<boolean>) => checks.push(result) },
    }));
    void Promise.all(checks).then(async results => {
      if (!signal.aborted && results.every(Boolean)) await finish();
    }).catch(error => window.alert("Schließen fehlgeschlagen: " + error))
      .finally(() => { pending = false; });
  }).then(off => {
    release = off;
    if (signal.aborted) off();
    else signal.addEventListener("abort", off);
  }).catch(console.error);
}

export function integrateIde(context: Context, closeGit: () => void, toggleTerminal: () => void) {
  const controller = new AbortController();
  const { signal } = controller;
  const reset = createStatus(context.projectPath, signal);
  const filesRoot = byId("files-panel");
  const files = createFilesPanel(filesRoot, context);
  const root = byId("ide-editor");
  const editor = run(() => modules["./editor.ts"]?.createEditor?.(root, context));
  const search = run(() => modules["./project-search.ts"]?.createProjectSearch?.(byId("ide-search"), context));
  const problems = run(() => modules["./problems.ts"]?.createProblemsPanel?.(byId("ide-problems"), context));
  const language = run(() => modules["./language-service.ts"]?.createLanguageService?.(context));
  const parts = [language, problems, editor, search];
  const layout = setupIdeLayout(signal, !!editor, search, !!problems, () => {
    if (!filesRoot.hidden) files.toggle();
    closeGit();
  }, toggleTerminal);
  bindIdeKeys(signal, search && layout.search, editor && (() => { run(() => editor.saveAll()); }));
  if (editor && isTauri()) guardClose(signal);

  let frame = 0;
  function schedule() {
    if (!editor || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (root.clientWidth && root.clientHeight) run(() => editor.layout());
    });
  }
  const observer = new ResizeObserver(schedule);
  if (editor) observer.observe(root);
  window.addEventListener("resize", schedule, { signal });
  window.addEventListener("codlero:open-file", event => {
    const file = (event as CustomEvent).detail;
    if (file?.projectPath !== context.projectPath()) return;
    layout.revealEditor();
    schedule();
  }, { capture: true, signal });

  let previous: string | undefined;
  function refresh() {
    if (previous === context.projectPath()) return;
    previous = context.projectPath();
    reset();
    files.refresh();
    for (const part of parts) run(() => part?.refresh());
    schedule();
  }
  function dispose() {
    if (signal.aborted) return;
    controller.abort();
    observer.disconnect();
    cancelAnimationFrame(frame);
    for (const part of parts) run(() => part?.dispose());
    (files as { dispose?(): void }).dispose?.();
  }
  window.addEventListener("pagehide", event => { if (!event.persisted) dispose(); }, { signal });
  import.meta.hot?.dispose(dispose);
  return { files, refresh, revealChats: layout.revealChats };
}
