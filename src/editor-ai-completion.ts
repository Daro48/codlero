import type { editor, IPosition } from "monaco-editor";
import type { Runtime } from "./editor-ai.ts";

export function permitted(path:string) {
  return !/(^|\/)(\.git|\.env[^/]*|\.npmrc|\.netrc|\.ssh|\.aws|id_(rsa|ed25519)|credentials[^/]*|secrets?([.][^/]*)?|[^/]+\.(pem|key|p12|pfx))(\/|$)/i.test(path)
    && !/[\x00-\x1f]|[. ](\/|$)/.test(path);
}

export function sensitive(text:string) {
  return /-----BEGIN [^\n]*PRIVATE KEY-----|\b(?:sk-[\w-]{16,}|gh[pousr]_\w{20,}|AKIA[A-Z0-9]{16})|(?:password|secret|api[_-]?key|token)["']?\s*[:=]\s*["'][^"'\n]{4,}/i.test(text);
}

export function nearby(model:editor.ITextModel,start:IPosition,end:IPosition) {
  const a = model.getOffsetAt(start), b = model.getOffsetAt(end);
  const read = (lo:number,hi:number)=>{
    const l=model.getPositionAt(lo), r=model.getPositionAt(hi);
    return model.getValueInRange({startLineNumber:l.lineNumber,startColumn:l.column,endLineNumber:r.lineNumber,endColumn:r.column});
  };
  return {prefix:read(Math.max(0,a-3000),a),suffix:read(b,Math.min(model.getValueLength(),b+1000))};
}

type View = editor.IStandaloneCodeEditor;
export function completions(rt:Runtime) {
  const {monaco:m}=rt;
  let automatic:string|null=null;
  let manual:View|undefined;
  let job:{view:View,key:string,controller:AbortController,result:Promise<string>,users:number}|undefined;
  function cancel(view?:View) {
    if (!view || job?.view===view) { job?.controller.abort(); job=undefined; }
    if (!view || manual===view) manual=undefined;
  }
  const provider=m.languages.registerInlineCompletionsProvider({scheme:"file",language:"*"},{
    disposeInlineCompletions(){},
    async provideInlineCompletions(model,pos,context,token) {
      const view=rt.active(), root=rt.getRoot();
      const explicit=manual===view && context.triggerKind===m.languages.InlineCompletionTriggerKind.Explicit;
      if (!root || (!explicit && automatic!==root) || !view || token.isCancellationRequested ||
          context.selectedSuggestionInfo || view.getModel()!==model || !view.hasTextFocus() ||
          view.getOption(m.editor.EditorOption.readOnly) || view.getSelections()?.length!==1 ||
          !view.getSelection()?.isEmpty()) return;
      const path=rt.path(model);
      if (!path) return;
      const version=model.getVersionId(),language=model.getLanguageId();
      const key=JSON.stringify([root,model.id,language,version,pos.lineNumber,pos.column]);
      const current=()=>rt.getRoot()===root && rt.active()===view && view.hasTextFocus() &&
        view.getModel()===model && !model.isDisposed() && model.getVersionId()===version &&
        model.getLanguageId()===language && view.getPosition()?.equals(pos) && rt.path(model)===path;
      if (!job || job.key!==key || job.view!==view) {
        cancel();
        const controller=new AbortController(), signal=controller.signal;
        const result=(async()=>{
          if (!explicit) await new Promise<void>(resolve=>{
            const timer=setTimeout(resolve,450);
            signal.addEventListener("abort",()=>{clearTimeout(timer);resolve();},{once:true});
          });
          if (signal.aborted || !current()) return "";
          const {prefix,suffix}=nearby(model,pos,pos);
          if ((!explicit && !prefix.trim()) || sensitive(prefix+suffix)) return "";
          const {text}=await rt.request({kind:"complete",path,version,language,prefix,suffix},signal);
          if (!signal.aborted && current()) {
            const now=nearby(model,pos,pos);
            if (now.prefix!==prefix || now.suffix!==suffix) return "";
          }
          return text && text.length<=2000 && text.trim() && !suffix.startsWith(text) ? text : "";
        })().catch(()=>"");
        job={view,key,controller,result,users:0};
      }
      const pending=job;
      pending.users++;
      const subscription=token.onCancellationRequested(()=>{
        if (--pending.users===0 && job===pending) cancel();
      });
      try {
        const text=await pending.result;
        if (!text || token.isCancellationRequested || pending.controller.signal.aborted || !current()) return;
        return {items:[{insertText:text,range:m.Range.fromPositions(pos)}]};
      } finally { subscription.dispose(); }
    }
  });
  return {
    bind(view:View) {
      const reset=()=>cancel(view);
      return [
        view.onDidChangeModel(reset),view.onDidChangeModelContent(reset),view.onDidChangeCursorSelection(reset),
        view.onDidBlurEditorText(reset),{dispose:reset},
        view.addAction({id:"codlero.ai.complete",label:"KI · Inline-Vorschlag anfordern",precondition:"!editorReadonly",
          contextMenuGroupId:"codlero.ai",run:async()=>{
            cancel();
            view.focus();
            manual=view;
            try { await view.getAction("editor.action.inlineSuggest.trigger")?.run(); }
            finally { manual=undefined; }
          }}),
        view.addAction({id:"codlero.ai.auto",label:"KI · Automatische Vorschläge konfigurieren",
          contextMenuGroupId:"codlero.ai",run:()=>{
            const root=rt.getRoot();
            if (!root) return;
            cancel();
            automatic=null;
            if (window.confirm("Automatische KI-Vorschläge für dieses Projekt aktivieren? Beim Tippen werden Dateipfad, Sprache und bis zu 4.000 Zeichen an den KI-Anbieter gesendet. Abbrechen deaktiviert die Automatik.")) automatic=root;
          }})
      ];
    },
    dispose(){ cancel(); provider.dispose(); }
  };
}
