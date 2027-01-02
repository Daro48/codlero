import type { editor } from "monaco-editor";
import type { EditorAIResult, Runtime } from "./editor-ai.ts";
import { validPath } from "./editor-tabs.ts";
import { permitted, sensitive } from "./editor-ai-completion.ts";

type Edit = NonNullable<EditorAIResult["edits"]>[number];
type Block = {line:number,start:number,before:string,after:string,state:"offen"|"angenommen"|"abgelehnt"};
type Snapshot = {model:editor.ITextModel,version:number,text:string};

export function editable(rt:Runtime,model:editor.ITextModel) {
  return !rt.monaco.editor.getEditors().some(view=>view.getModel()===model &&
    view.getOption(rt.monaco.editor.EditorOption.readOnly));
}

export function snapshots(rt:Runtime,models:editor.ITextModel[]) {
  const versions=new Map<string,Snapshot>();
  let total=0;
  if (!models.length || models.length>8) throw Error("Bitte 1 bis 8 Dateien auswählen.");
  for (const model of models) {
    const path=rt.path(model);
    if (!path || versions.has(path) || !editable(rt,model)) throw Error("Datei geschlossen oder schreibgeschützt.");
    if ((total+=model.getValueLength())>120000) throw Error("Maximal 120.000 UTF-16-Codeeinheiten insgesamt. Bitte weniger oder kleinere Dateien auswählen.");
    const text=model.getValue();
    if (sensitive(text) || text.includes("\0")) throw Error(path+" enthält möglicherweise Zugangsdaten oder Binärdaten.");
    versions.set(path,{model,version:model.getVersionId(),text});
  }
  return versions;
}

// Keep terminators so an edit to the final newline is independently reviewable.
export function blocks(before:string,after:string) {
  const a=before.match(/[^\n]*\n|[^\n]+$/g)??[], b=after.match(/[^\n]*\n|[^\n]+$/g)??[];
  let i=0,j=0,start=0,n=a.length,m=b.length;
  const result:Block[]=[];
  while (i<n && j<m && a[i]===b[j]) { start+=a[i++].length; j++; }
  while (n>i && m>j && a[n-1]===b[m-1]) { n--; m--; }
  const stride=m-j+1, base=i;
  // Bound memory for large rewrites. The remaining middle becomes one block.
  const table=(n-i+1)*stride<=1000000 ? new Uint32Array((n-i+1)*stride) : null;
  const index=(x:number,y:number)=>(x-base)*stride+y-base;
  if (table) for (let x=n-1;x>=i;x--) for (let y=m-1;y>=j;y--) {
    const k=index(x,y);
    table[k]=a[x]===b[y]?1+table[k+stride+1]:Math.max(table[k+1],table[k+stride]);
  }
  while (i<n || j<m) {
    if (table && i<n && j<m && a[i]===b[j]) { start+=a[i++].length; j++; continue; }
    const x=i,y=j;
    if (!table) { i=n; j=m; }
    else while (i<n || j<m) {
      if (i<n && j<m && a[i]===b[j]) break;
      if (j===m || (i<n && table[index(i+1,j)]>=table[index(i,j+1)])) i++;
      else j++;
    }
    const old=a.slice(x,i).join("");
    result.push({line:x+1,start,before:old,after:b.slice(y,j).join(""),state:"offen"});
    start+=old.length;
  }
  return result;
}

export function review(rt:Runtime,root:string,versions:Map<string,Snapshot>,edits:Edit[]) {
  const paths=new Set<string>();
  let size=0;
  if (edits.length>8) throw Error("Zu viele Dateien.");
  return edits.map(({path,before,after})=>{
    if (!validPath(path) || !permitted(path) || paths.has(path.toLowerCase()) ||
        typeof before!=="string" || typeof after!=="string" || (size+=before.length+after.length)>1000000 ||
        (before+after).includes("\0")) throw Error("Ungültige, doppelte oder zu große Änderung.");
    paths.add(path.toLowerCase());
    const source=versions.get(path);
    if (!source || source.text!==before) throw Error("Änderung passt zu keinem gesendeten Ausgangsdokument.");
    let snapshot=source;
    after=after.replace(/\r\n|\r|\n/g,source.model.getEOL());
    let expected=before;
    const changes=blocks(before,after);
    function check() {
      if (rt.getRoot()!==root) throw Error("Projekt gewechselt.");
      const model=rt.lookup(path);
      if (!model || model.isDisposed()) throw Error("Datei zuerst im Editor öffnen.");
      if (!editable(rt,model)) throw Error("Datei ist schreibgeschützt.");
      if (snapshot.model!==model || snapshot.version!==model.getVersionId() || model.getValue()!==expected)
        throw Error("Dateiversion oder Inhalt abweichend. Bitte neu anfordern.");
      return model;
    }
    function apply(change?:Block) {
      const model=check();
      const accepted=changes.filter(c=>c.state==="angenommen");
      if (change && (!changes.includes(change) || change.state!=="offen")) throw Error("Bereits entschieden.");
      if (!change && !accepted.length) return;
      const shift=change ? accepted.reduce((sum,c)=>sum+(c.start<change.start?c.after.length-c.before.length:0),0):0;
      const start=change?change.start+shift:0;
      const end=change?start+change.before.length:expected.length;
      const text=change?.after??before;
      const next=expected.slice(0,start)+text+expected.slice(end);
      if (next.replace(/\r\n|\r|\n/g,model.getEOL())!==next) throw Error("Abweichende Zeilenenden.");
      const range=rt.monaco.Range.fromPositions(model.getPositionAt(start),model.getPositionAt(end));
      model.pushStackElement();
      try { model.pushEditOperations(null,[{range,text}],()=>null); }
      finally { model.pushStackElement(); }
      if (model.getValue()!==next) throw Error("Ergebnis prüfen und ggf. im Editor rückgängig machen.");
      expected=next;
      snapshot={model,version:model.getVersionId(),text:next};
      if (change) change.state="angenommen";
      else accepted.forEach(c=>c.state="offen");
    }
    check();
    function reject(change:Block) {
      if (changes.includes(change) && change.state==="offen") change.state="abgelehnt";
    }
    return {path,changes,apply,check,reject};
  }).filter(file=>file.changes.length);
}

export type Review = ReturnType<typeof review>;
export function restore(files:Review) {
  const errors:string[]=[];
  for (const file of files) {
    if (!file.changes.some(c=>c.state==="angenommen")) continue;
    try { file.apply(); } catch (error) { errors.push(file.path+" · "+String(error)); }
  }
  return errors;
}
