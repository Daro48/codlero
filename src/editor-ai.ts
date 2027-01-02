import "./editor-ai.css";
import { getActiveEditor, getMonaco } from "./editor-api.ts";
import { absolutePath } from "./editor-monaco-models.ts";
import { validPath } from "./editor-tabs.ts";
import { completions, permitted } from "./editor-ai-completion.ts";
import { actions } from "./editor-ai-actions.ts";
import type { editor, IDisposable } from "monaco-editor";

type Span = {startLine:number,startColumn:number,endLine:number,endColumn:number};
export type EditorAIRequest = {
  kind:"complete"|"explain"|"edit"|"diagnose";
  path:string; language:string; version:number; prefix:string; suffix:string;
  selection?:string; instruction?:string;
  diagnostics?:Array<Span & {message:string}>;
  range?:Span;
  documents?:Array<{path:string,text:string,version:number}>;
};
export type EditorAIResult = {text:string,edits?:Array<{path:string,before:string,after:string}>};
export type Options = {
  getRoot:()=>string|null;
  request:(input:EditorAIRequest,signal:AbortSignal)=>Promise<EditorAIResult>;
};
export type Runtime = Options & {
  monaco:typeof import("monaco-editor");
  active:typeof getActiveEditor;
  path:(model:editor.ITextModel)=>string|null;
  lookup:(path:string)=>editor.ITextModel|null;
};

export function installEditorAI(options:Options):()=>void {
  const life = new AbortController();
  const resources = new Set<IDisposable>();
  function dispose() {
    life.abort();
    for (const resource of resources) resource.dispose();
    resources.clear();
  }
  void getMonaco().then(monaco=>{
    if (life.signal.aborted) return;
    const uri = (root:string,path:string)=>monaco.Uri.file(absolutePath({projectPath:root,path}));
    function lookup(path:string) {
      const projectPath = options.getRoot();
      if (!projectPath || !validPath(path) || !permitted(path)) return null;
      const event = new CustomEvent("codlero:editor-is-open",{cancelable:true,detail:{projectPath,path,checked:false}});
      window.dispatchEvent(event);
      return event.defaultPrevented && event.detail.checked ? monaco.editor.getModel(uri(projectPath,path)) : null;
    }
    function path(model:editor.ITextModel) {
      const root = options.getRoot();
      if (!root || model.uri.scheme !== "file" || model.isDisposed()) return null;
      const base = uri(root,"x").path.slice(0,-1);
      const relative = model.uri.path.slice(base.length);
      return model.uri.path.startsWith(base) && lookup(relative) === model ? relative : null;
    }
    let root:string|null|undefined;
    function refresh() {
      if (root===options.getRoot() || life.signal.aborted) return;
      for (const resource of resources) resource.dispose();
      resources.clear();
      root=options.getRoot();
      if (root) connect();
    }
    function connect() {
      const runtime = {...options,monaco,getRoot:()=>options.getRoot()===root?root??null:null,active:getActiveEditor,path,lookup};
      const inline = completions(runtime);
      resources.add(inline);
      const panel = actions(runtime);
      resources.add(panel);
      const seen = new WeakSet<editor.ICodeEditor>();
      function attach(view:editor.ICodeEditor) {
        if (seen.has(view) || !view.getDomNode()?.closest(".ed-host")) return;
        if (!("addAction" in view) || typeof view.addAction!=="function") return;
        const standalone=view as editor.IStandaloneCodeEditor;
        seen.add(view);
        const bindings = [...inline.bind(standalone),...panel.bind(standalone)];
        const group = {dispose(){
          resources.delete(group);
          for (const item of bindings.splice(0)) item.dispose();
        }};
        bindings.push(view.onDidDispose(group.dispose));
        resources.add(group);
      }
      // Wait until the standalone editor constructor has initialized its action services.
      let connected=true;
      resources.add({dispose(){ connected=false; }});
      resources.add(monaco.editor.onDidCreateEditor(view=>queueMicrotask(()=>{
        if (connected && monaco.editor.getEditors().includes(view)) attach(view);
      })));
      monaco.editor.getEditors().forEach(attach);
    }
    refresh();
    window.addEventListener("codlero:editor-active",refresh,{signal:life.signal});
    window.addEventListener("pagehide",dispose,{signal:life.signal});
    const timer=setInterval(refresh,500);
    life.signal.addEventListener("abort",()=>clearInterval(timer),{once:true});
  }).catch(()=>{ dispose(); console.warn("Editor-KI konnte nicht gestartet werden."); });
  return dispose;
}
