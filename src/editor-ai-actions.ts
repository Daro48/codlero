import type { editor } from "monaco-editor";
import type { EditorAIRequest, Runtime } from "./editor-ai.ts";
import { nearby, sensitive } from "./editor-ai-completion.ts";
import { editable, restore, review, snapshots, type Review } from "./editor-ai-diff.ts";

type Kind=Exclude<EditorAIRequest["kind"],"complete">;
type View=editor.IStandaloneCodeEditor;
const labels={edit:"Markierung bearbeiten",explain:"Markierung erklären",diagnose:"Diagnosen erklären"};

export async function ask(rt:Runtime,input:EditorAIRequest,models:editor.ITextModel[],signal:AbortSignal) {
  const root=rt.getRoot();
  const active=models[0];
  const current=()=>root && rt.getRoot()===root && rt.lookup(input.path)===active &&
    !active.isDisposed() && active.getVersionId()===input.version && active.getLanguageId()===input.language;
  if (!current()) throw Error("Dokument gewechselt oder geändert.");
  const sources=input.kind==="edit"?snapshots(rt,models):undefined;
  const request={...input};
  delete request.documents;
  if (sources) request.documents=Array.from(sources,([path,{text,version}])=>({path,text,version}));
  if ([input.selection,input.instruction,input.prefix+input.suffix,...(input.diagnostics??[]).map(d=>d.message)]
      .some(value=>value && sensitive(value))) throw Error("Mögliche Zugangsdaten im Kontext.");
  signal.throwIfAborted();
  const result=await rt.request(request,signal);
  signal.throwIfAborted();
  if (!root || !current()) throw Error("Ausgangsdokument inzwischen geändert. Bitte neu anfordern.");
  const files=sources?review(rt,root,sources,result.edits??[]):[];
  return {text:result.text,files};
}

function node<K extends keyof HTMLElementTagNameMap>(tag:K,text="") {
  const el=document.createElement(tag);
  el.textContent=text;
  return el;
}
function button(label:string,run:()=>void) {
  const el=node("button",label);
  el.type="button";
  el.onclick=run;
  return el;
}

function renderDiff(body:HTMLElement,files:Review,status:HTMLElement) {
  const rows:Array<()=>void>=[];
  const update=()=>{
    rows.forEach(refresh=>refresh());
    undo.disabled=!files.some(file=>file.changes.some(c=>c.state==="angenommen"));
  };
  const undo=button("Ausgangsstand wiederherstellen",()=>{
    const errors=restore(files);
    status.textContent=errors.join("\n") || "Ausgangsstand wiederhergestellt.";
    update();
  });
  body.append(node("p","Annehmen ändert den Editorinhalt. Rückgängig ist auch im Editor möglich."),undo);
  for (const file of files) {
    const group=node("details");
    group.open=true;
    const summary=node("summary");
    group.append(summary);
    rows.push(()=>{
      const open=file.changes.filter(c=>c.state==="offen").length;
      summary.textContent=file.path+" · "+open+" von "+file.changes.length+" offen";
    });
    for (const change of file.changes) {
      const row=node("section"),title=node("strong");
      const accept=button("Annehmen",()=>{
        try { file.apply(change); status.textContent=""; update(); }
        catch (error) { status.textContent=file.path+" · "+String(error); }
      });
      const reject=button("Ablehnen",()=>{ file.reject(change); update(); });
      row.append(title);
      for (const [sign,value] of [["−",change.before],["+",change.after]]) {
        if (!value) continue;
        const code=node("pre",value.replace(/^/gm,sign+" ").replace(/\n[+−] $/,"\n")+
          (value.endsWith("\n")?"":"  ↵ fehlt"));
        code.className=sign==="+"?"added":"removed";
        row.append(code);
      }
      row.append(accept,reject);
      rows.push(()=>{
        title.textContent="Ausgangszeile "+change.line+" · "+change.state;
        accept.disabled=reject.disabled=change.state!=="offen";
      });
      group.append(row);
    }
    body.append(group);
  }
  update();
}

export function actions(rt:Runtime) {
  let close:(()=>void)|undefined;
  function open(view:View,kind:Kind) {
    close?.();
    const model=view.getModel(),sel=view.getSelection();
    if (!model || !sel) return;
    const dialog=node("dialog"),body=node("div"),status=node("output");
    dialog.className="editor-ai";
    const controller=new AbortController();
    const finish=()=>{
      if (close!==finish) return;
      close=undefined;
      controller.abort();
      subscriptions.forEach(item=>item.dispose());
      dialog.close();
      dialog.remove();
    };
    const subscriptions=[view.onDidChangeModel(finish),view.onDidDispose(finish),model.onWillDispose(finish)];
    close=finish;
    dialog.onclose=finish;
    const header=node("header");
    header.append(node("strong","KI · "+labels[kind]),button("Schließen",finish));
    status.setAttribute("role","status");
    dialog.append(header,status,body);
    document.body.append(dialog);
    dialog.showModal();
    const path=rt.path(model);
    if (!path) { status.textContent="Datei für KI nicht verfügbar."; return; }
    const start=sel.getStartPosition(),end=sel.getEndPosition();
    const input:EditorAIRequest={
      kind,path,version:model.getVersionId(),language:model.getLanguageId(),
      ...nearby(model,start,end),
      range:{startLine:start.lineNumber,startColumn:start.column,endLine:end.lineNumber,endColumn:end.column}
    };
    if (kind!=="diagnose") {
      if (sel.isEmpty() || view.getSelections()?.length!==1) {
        status.textContent="Bitte zuerst einen zusammenhängenden Bereich markieren."; return;
      }
      input.selection=model.getValueInRange(sel);
    } else {
      input.diagnostics=rt.monaco.editor.getModelMarkers({resource:model.uri})
        .filter(d=>d.startLineNumber<=end.lineNumber && d.endLineNumber>=start.lineNumber)
        .map(d=>({startLine:d.startLineNumber,startColumn:d.startColumn,endLine:d.endLineNumber,
          endColumn:d.endColumn,message:d.message}));
      if (!input.diagnostics.length) { status.textContent="Keine Diagnosen in diesen Zeilen."; return; }
    }
    async function send(models:editor.ITextModel[]) {
      status.textContent="KI-Anfrage läuft … Zum Abbrechen schließen.";
      try {
        const {text,files}=await ask(rt,input,models,controller.signal);
        if (controller.signal.aborted) return;
        status.textContent=kind==="edit" && !files.length?"Keine Änderungen vorgeschlagen.":"";
        body.replaceChildren(node("pre",text));
        if (files.length) renderDiff(body,files,status);
      } catch (error) {
        if (!controller.signal.aborted) status.textContent=String(error);
      }
    }
    if (kind!=="edit") { void send([model]); return; }
    const instruction=node("textarea");
    instruction.placeholder="Was soll sich an der Markierung ändern?";
    instruction.setAttribute("aria-label","Bearbeitungsauftrag");
    body.append(instruction,node("p","Vollständige Editorinhalte einschließlich ungespeicherter Änderungen an die KI senden · maximal 8 Dateien und 120.000 UTF-16-Codeeinheiten."));
    const selected=new Set([model]);
    const count=node("p");
    const recount=()=>{
      count.textContent=selected.size+" Dateien · "+[...selected].reduce((n,m)=>n+m.getValueLength(),0).toLocaleString("de-DE")+" UTF-16-Codeeinheiten";
    };
    for (const other of [model,...rt.monaco.editor.getModels().filter(m=>m!==model)]) {
      const name=rt.path(other);
      if (!name || !editable(rt,other)) continue;
      const label=node("label"),box=node("input");
      box.type="checkbox";
      box.checked=box.disabled=other===model;
      box.onchange=()=>{
        if (box.checked) selected.add(other); else selected.delete(other);
        recount();
      };
      label.append(box,name+(other===model?" (aktiv)":""));
      body.append(label);
      subscriptions.push(other.onWillDispose(finish));
    }
    recount();
    const submit=button("Vorschau anfordern",async()=>{
      if (!instruction.value.trim()) { instruction.focus(); return; }
      input.instruction=instruction.value.trim();
      submit.disabled=true;
      try { await send([...selected]); } finally { submit.disabled=false; }
    });
    body.append(count,submit);
    instruction.focus();
  }
  return {
    bind(view:View) {
      return (Object.keys(labels) as Kind[]).map(kind=>view.addAction({
        id:"codlero.ai."+kind,label:"KI · "+labels[kind],contextMenuGroupId:"codlero.ai",
        precondition:kind==="edit"?"!editorReadonly":undefined,run:()=>open(view,kind)
      }));
    },
    dispose(){ close?.(); }
  };
}
