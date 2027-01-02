import { test } from "node:test";
import assert from "node:assert/strict";
import { recovery } from "../src/editor-recovery.ts";
import { DocumentBuffer } from "../src/editor-documents.ts";

test("External deletion invalidates close approval even without a text edit",()=>{
  const doc = new DocumentBuffer("a.ts",{text:"unchanged",revision:"1",size:9,reason:null},
    {read:async()=>assert.fail(),write:async()=>assert.fail(),saved:()=>assert.fail()},()=>assert.fail());
  const approved = doc.closeToken;
  doc.invalidate("deleted");
  assert.equal(doc.dirty,false);
  assert.equal(doc.conflict,true);
  assert.notEqual(doc.closeToken,approved);
  const discard = doc.closeToken;
  doc.invalidate("deleted");
  assert.notEqual(doc.closeToken,discard);
});

test("Repeated project switches preserve one draft per project",()=>{
  const {storage,store,draft} = fixture();
  const other = store.update("C:/other","a.ts",undefined,{revision:"2",text:"other"});
  for (let i=0;i<20;i++) {
    assert.deepEqual(recovery(storage).list("C:/work"),[draft]);
    assert.deepEqual(recovery(storage).list("C:/other"),[other]);
  }
});

function fixture() {
  let raw = null;
  const storage = {getItem:()=>raw,setItem:(_,value)=>{raw=value;}};
  const store = recovery(storage);
  const draft = store.update("C:/work","a.ts",undefined,{revision:"1",text:"draft"});
  return {storage,store,draft};
}

test("Restart without cleanup, Windows project separation and stale updates",()=>{
  const {storage,draft} = fixture();
  const next = recovery(storage);
  assert.deepEqual(next.list("c:\\work"),[draft]);
  assert.deepEqual(next.list("C:/Work"),[]);
  assert.deepEqual(next.list("C:/other"),[]);
  assert.throws(()=>next.update("C:/work","a.ts",undefined,draft));
  next.update("C:/work","a.ts",draft);
  assert.deepEqual(next.list("C:/work"),[]);
});

test("Same revision restores only in memory, changed and dirty buffers stay intact",async()=>{
  const {draft} = fixture();
  let writes = 0, view = "";
  const io = {write:async()=>{writes++;throw Error("disk full");},saved:()=>assert.fail()};
  const make = revision=>new DocumentBuffer("a.ts",{text:"disk",revision},io,t=>{view=t;});
  const changed = make("2");
  assert.equal(changed.restoreDraft(draft),false);
  assert.equal(changed.text,"disk");
  const doc = make("1");
  assert.ok(doc.restoreDraft(draft));
  assert.equal(view,"draft");
  assert.equal(writes,0);
  doc.edit("latest");
  assert.equal(doc.restoreDraft(draft),false);
  await doc.save();
  assert.equal(writes,1);
  assert.ok(doc.dirty);
  assert.equal(doc.text,"latest");
  assert.match(doc.issue,/disk full/);
});

test("Quota, invalid JSON, secrets and oversized snapshots fail closed",()=>{
  const {storage,store,draft} = fixture();
  for (const [path,text] of [[".env","x"],["a","token=abc"],["b","x".repeat(1048576)]])
    assert.throws(()=>store.update("C:/work",path,undefined,{revision:"1",text}));
  storage.setItem = ()=>{throw Error("quota");};
  assert.throws(()=>store.update("C:/work","a.ts",draft),/quota/);
  assert.deepEqual(store.list("C:/work"),[draft]);
  storage.getItem = ()=>"{";
  assert.throws(()=>store.list("C:/work"));
});
