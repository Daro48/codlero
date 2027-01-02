/// <reference types="vite/client" />
import "monaco-editor/nls/lang/de.js";
import Editor from "monaco-editor/editor/editor.worker.js?worker";
import Typescript from "monaco-editor/languages/features/typescript/ts.worker.js?worker";
import Json from "monaco-editor/languages/features/json/json.worker.js?worker";
import Css from "monaco-editor/languages/features/css/css.worker.js?worker";
import Html from "monaco-editor/languages/features/html/html.worker.js?worker";

// Monaco shares language workers across views and projects.
const workers = new Set<Worker>();
function shutdown(event: PageTransitionEvent) {
  if (!event.persisted) for (const worker of workers) worker.terminate();
}

export function getWorker(_: string, label: string) {
  const worker = createWorker(label);
  const terminate = worker.terminate.bind(worker);
  worker.terminate = () => {
    if (!workers.delete(worker)) return;
    if (!workers.size) window.removeEventListener("pagehide",shutdown);
    terminate();
  };
  if (!workers.size) window.addEventListener("pagehide",shutdown);
  workers.add(worker);
  return worker;
}

function createWorker(label:string) {
  switch (label) {
    case "typescript": case "javascript": case "jsx": case "tsx": return new Typescript();
    case "json": case "jsonc": return new Json();
    case "css": case "scss": case "less": return new Css();
    case "html": case "handlebars": case "razor": return new Html();
    default: return new Editor();
  }
}
