import test from "node:test";
import assert from "node:assert/strict";
import {registerIntelliSense} from "../src/intellisense.ts";

function setup() {
  const path = "/p/app.ts", lib = "/p/lib.ts";
  const versions = new Map([[path, "1"], [lib, "2"]]);
  const providers: Record<string, any> = {};
  const replies: Record<string, any> = {};
  const batches: unknown[] = [];
  let active = 0, version = 1;
  const register = (key: string, value: any) => {
    providers[key] = value;
    active++;
    return {dispose() { active--; }};
  };
  class Range {
    constructor(a,b,c,d) { Object.assign(this,{startLineNumber:a,startColumn:b,endLineNumber:c,endColumn:d}); }
  }
  const api = {
    editor: {
      getModel: () => null,
      registerEditorOpener: value => register("open", value),
      addEditorAction: action => register(action.id, action),
      registerCommand: register
    },
    languages: new Proxy({CompletionItemKind:{}}, {get(obj,key) {
      return obj[key] ?? ((_,provider) => register(String(key),provider));
    }}),
    Uri: {file: p => p}, Range, KeyCode:{}, KeyMod:{}
  };
  const client = {
    projectPath: () => "/p",
    request: async (method,params) => typeof replies[method] === "function" ? replies[method](params) : replies[method],
    fileVersion: async p => versions.get(p) ?? null,
    fileText: async () => "😀\r\n😀abc",
    applyEdits: async edits => { batches.push(edits); return true; },
    openFile: async () => {}
  };
  const model = {uri:{fsPath:path},getVersionId:()=>version,isDisposed:()=>false,
    getOffsetAt:p=>p.column-1, getPositionAt:i=>({lineNumber:1,column:i+1}), getWordAtPosition:()=>null};
  const start = () => registerIntelliSense(api as any,client);
  const handle = start();
  return {path,lib,versions,providers,replies,batches,model,start,handle,active:()=>active,change:()=>version++};
}

test("auto import resolves compiler data and inserts at UTF-16 column",async()=>{
  const {providers,replies,path,model,handle}=setup();
  const provider=providers.registerCompletionItemProvider;
  replies.completion={entries:[{name:"Card",source:"./lib",data:{exportName:"Card"}}]};
  const text='import { Card } from "./lib";\n';
  replies.completionDetails=params=>{
    assert.equal(params.offset,4);
    assert.equal(params.data.exportName,"Card");
    return {displayParts:[{text:"function Card"}],codeActions:[{changes:[{fileName:path,
      textChanges:[{span:{start:2,length:0},newText:text}]}]}]};
  };
  model.getWordAtPosition=()=>({word:"Ca",startColumn:3,endColumn:5});
  const list=await provider.provideCompletionItems(model,{lineNumber:1,column:5},{},{});
  assert.equal(list.suggestions[0].additionalTextEdits[0].text,text,"immediate click before resolve");
  const item=await provider.resolveCompletionItem(list.suggestions[0],{});
  assert.equal(item.detail,"function Card");
  assert.equal(item.additionalTextEdits[0].range.startColumn,3);
  assert.equal(item.additionalTextEdits[0].text,text);
  handle.dispose();
});

test("grouped references exclude definitions and count CRLF and surrogate pairs",async()=>{
  const {providers,replies,lib,model,handle}=setup();
  const ref={fileName:lib,textSpan:{start:6,length:3}};
  replies.references=[{references:[{...ref,isDefinition:true}]},{references:[ref]}];
  const hits=await providers.registerReferenceProvider.provideReferences(model,{column:1},{includeDeclaration:false},{});
  assert.equal(hits.length,1);
  assert.deepEqual({...hits[0].range},{startLineNumber:2,startColumn:3,endLineNumber:2,endColumn:6});
  handle.dispose();
});

test("quick fix checks all versions before a single batch and rejects stale or overlapping changes",async()=>{
  const {providers,replies,path,lib,model,versions,batches,change,handle}=setup();
  const changes=[path,lib].map(fileName=>({fileName,textChanges:[{span:{start:6,length:3},newText:"ok"}]}));
  replies.codeFixes=[{changes,description:"fix"}];
  const fixes=()=>providers.registerCodeActionProvider.provideCodeActions(model,null,
    {markers:[{code:"2304",startColumn:1,endColumn:2}]},{});
  const run=async()=> (await fixes()).actions[0].command.arguments[0];
  assert.equal(await (await run())(),true);
  assert.deepEqual(batches[0].map(e=>e.version),["1","2"]);
  const stale=await run();
  versions.set(lib,"3");
  assert.equal(await stale(),false);
  const old=await run();
  change();
  assert.equal(await old(),false);
  changes.push(changes[1]);
  assert.equal((await fixes()).actions.length,0);
  assert.equal(batches.length,1);
  handle.dispose();
});

test("cancellation, model changes, replacement and disposal invalidate outstanding requests",async()=>{
  const {providers,replies,model,change,active,start,handle}=setup();
  replies.hover={textSpan:{start:0,length:1}};
  const hover=token=>providers.registerHoverProvider.provideHover(model,{column:1},token);
  const token={isCancellationRequested:false};
  const pending=hover(token);
  token.isCancellationRequested=true;
  assert.equal(await pending,undefined);
  const stale=hover({});
  change();
  assert.equal(await stale,undefined);
  const count=active();
  const replaced=hover({});
  const replacement=start();
  handle.dispose();
  assert.equal(await replaced,undefined);
  assert.equal(active(),count);
  assert.ok(await hover({}));
  replacement.dispose();
  replacement.dispose();
  assert.equal(active(),0);
});
