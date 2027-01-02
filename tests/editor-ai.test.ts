import test from "node:test";
import assert from "node:assert/strict";
import { ask } from "../src/editor-ai-actions.ts";
import { restore } from "../src/editor-ai-diff.ts";
import { completions } from "../src/editor-ai-completion.ts";
import type { Runtime, EditorAIRequest } from "../src/editor-ai.ts";
import type { editor } from "monaco-editor";

const input:EditorAIRequest={kind:"edit",path:"a.ts",version:7,language:"typescript",
  selection:"a",prefix:"",suffix:"",instruction:"Ändern"};
const signal=new AbortController().signal;
function fixture(request:Runtime["request"]) {
  const values=["a\nkeep\nb\nkeep\nc\n","unsaved"];
  const versions=[7,9],history:string[]=[];
  const models=values.map((_,i)=>({
    id:String(i),getVersionId:()=>versions[i],getLanguageId:()=>"typescript",
    getValue:()=>values[i],getValueLength:()=>values[i].length,isDisposed:()=>false,
    getOffsetAt:()=>1,getPositionAt:(offset:number)=>({lineNumber:1,column:offset+1}),
    getValueInRange:({startColumn,endColumn}:any)=>values[i].slice(startColumn-1,endColumn-1),
    getEOL:()=>"\n",pushStackElement(){},
    pushEditOperations(_:unknown,[{range:[a,b],text}]:any) {
      history.push(values[i]);
      values[i]=values[i].slice(0,a.column-1)+text+values[i].slice(b.column-1);
      versions[i]++;
    }
  })) as unknown as editor.ITextModel[];
  const paths=["a.ts","lib/b.ts"];
  const rt={request,getRoot:()=>"project",lookup:(p:string)=>models[paths.indexOf(p)],
    path:(m:editor.ITextModel)=>paths[models.indexOf(m)],
    monaco:{Range:{fromPositions:(...args:any[])=>args},editor:{getEditors:()=>[],EditorOption:{}}}
  } as unknown as Runtime;
  return {rt,models,values,versions,history};
}

test("Vollständige ungespeicherte Dateien, Teilannahme mit Versatz und Wiederherstellung",async()=>{
  const {rt,models,values,history}=fixture(async ({documents})=>{
    assert.deepEqual(documents?.map(d=>[d.path,d.version,d.text]),[["a.ts",7,values[0]],["lib/b.ts",9,"unsaved"]]);
    return {text:"ok",edits:documents!.map(({path,text},i)=>({path,before:text,
      after:i?"new":"longer\nkeep\nB\nkeep\nC\n"}))};
  });
  const original=values.slice();
  const {files}=await ask(rt,input,models,signal);
  assert.deepEqual(values,original);
  const [a,b]=files;
  a.apply(a.changes[0]);
  a.reject(a.changes[1]);
  assert.throws(()=>a.apply(a.changes[1]));
  a.apply(a.changes[2]);
  b.apply(b.changes[0]);
  assert.deepEqual(values,["longer\nkeep\nb\nkeep\nC\n","new"]);
  assert.deepEqual(restore(files),[]);
  assert.deepEqual(values,original);
  assert.equal(history.length,5);
});

test("Nicht gesendete Dateien und falsche Ausgangstexte verhindern die Vorschau",async()=>{
  for (const path of ["lib/b.ts","a.ts","../a.ts"]) {
    const {rt,models}=fixture(async()=>({text:"",edits:[{path,before:"unsaved",after:"X"}]}));
    await assert.rejects(ask(rt,input,[models[0]],signal));
  }
});

test("Versions- und Inhaltskonflikte verhindern Annahme und Überschreiben beim Wiederherstellen",async()=>{
  const {rt,models,versions,values}=fixture(async()=>({text:"",edits:[{path:"a.ts",before:values[0],after:"X"}]}));
  const run=async()=>(await ask(rt,{...input,version:versions[0]},models,signal)).files[0];
  const a=await run();
  versions[0]++;
  assert.throws(()=>a.apply(a.changes[0]));
  const b=await run();
  b.apply(b.changes[0]);
  values[0]="eigene Änderung";
  assert.equal(restore([b]).length,1);
  assert.equal(values[0],"eigene Änderung");
});

test("Abbruch und Größenlimits",async()=>{
  const abort=new AbortController();
  const {rt,models,values}=fixture(async()=>{abort.abort();return {text:"late"};});
  await assert.rejects(ask(rt,input,models,abort.signal),{name:"AbortError"});
  await assert.rejects(ask(rt,input,Array(9).fill(models[0]),signal),/8 Dateien/);
  values[0]="🙂".repeat(60000);
  await assert.rejects(ask(rt,input,models,signal),/120.000/);
});

test("Inline nur manuell per Standard, ohne documents, Abbruch und veraltete Antworten",async()=>{
  let provider:any,auto:any,action:any,pending:any,cancel:any,disposed=false;
  const calls:AbortSignal[]=[];
  const {rt,models,versions}=fixture(async (req,s)=>{
    calls.push(s);
    assert.equal(req.kind,"complete");
    assert.equal("documents" in req,false);
    return {text:"bc"};
  });
  const pos={lineNumber:1,column:2,equals:()=>true};
  const provide=(triggerKind=1)=>provider.provideInlineCompletions(models[0],pos,{triggerKind},{
    onCancellationRequested:(fn:any)=>{cancel=fn;return {dispose(){}};}
  });
  const noop=()=>({dispose(){}});
  const view:any={getModel:()=>models[0],hasTextFocus:()=>true,getOption:()=>false,
    getSelections:()=>[{}],getSelection:()=>({isEmpty:()=>true}),getPosition:()=>pos,focus(){},
    onDidChangeModel:noop,onDidChangeModelContent:noop,onDidChangeCursorSelection:noop,onDidBlurEditorText:noop,
    addAction:(a:any)=>{if(a.id.endsWith(".complete")) action=a;else auto=a;return noop();},
    getAction:()=>({run:()=>pending=provide()})};
  rt.active=()=>view;
  Object.assign(rt.monaco,{languages:{InlineCompletionTriggerKind:{Automatic:0,Explicit:1},
    registerInlineCompletionsProvider:(_:any,p:any)=>{provider=p;return {dispose(){disposed=true;}};}}});
  const inline=completions(rt);
  inline.bind(view);
  assert.equal(await provide(),undefined);
  assert.equal(calls.length,0);
  await action.run();
  assert.equal((await pending).items[0].insertText,"bc");
  const second=action.run();
  cancel();
  await second;
  assert.ok(calls[1].aborted);
  assert.equal(await pending,undefined);
  const third=action.run();
  versions[0]++;
  await third;
  assert.equal(await pending,undefined);
  const before=calls.length;
  const previous=Object.getOwnPropertyDescriptor(globalThis,"window");
  try {
    let consent=false;
    Object.defineProperty(globalThis,"window",{configurable:true,value:{confirm:()=>consent}});
    const automatic=()=>provide(rt.monaco.languages.InlineCompletionTriggerKind.Automatic);
    assert.equal(await automatic(),undefined);
    auto.run();
    assert.equal(await automatic(),undefined);
    assert.equal(calls.length,before);
    consent=true;
    auto.run();
    assert.equal((await automatic()).items[0].insertText,"bc");
    assert.equal(calls.length,before+1);
    rt.getRoot=()=>"anderes Projekt";
    assert.equal(await automatic(),undefined);
    rt.getRoot=()=>"project";
    consent=false;
    auto.run();
    assert.equal(await automatic(),undefined);
    assert.equal(calls.length,before+1);
  } finally {
    if (previous) Object.defineProperty(globalThis,"window",previous);
    else Reflect.deleteProperty(globalThis,"window");
  }
  inline.dispose();
  assert.ok(disposed);
});
