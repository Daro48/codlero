/// <reference types="vite/client" />
import "monaco-editor/nls/lang/de.js";
import Editor from "monaco-editor/editor/editor.worker.js?worker";
import Typescript from "monaco-editor/languages/features/typescript/ts.worker.js?worker";
import Json from "monaco-editor/languages/features/json/json.worker.js?worker";
import Css from "monaco-editor/languages/features/css/css.worker.js?worker";
import Html from "monaco-editor/languages/features/html/html.worker.js?worker";

export function getWorker(_: string, label: string) {
  switch (label) {
    case "typescript": case "javascript": case "jsx": case "tsx": return new Typescript();
    case "json": case "jsonc": return new Json();
    case "css": case "scss": case "less": return new Css();
    case "html": case "handlebars": case "razor": return new Html();
    default: return new Editor();
  }
}
