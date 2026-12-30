import test from "node:test";
import assert from "node:assert/strict";
import { DocumentBuffer } from "../src/editor-documents.ts";
import { prepareRun } from "../src/editor-run.ts";
import { consumeRun } from "../src/terminal-run.ts";

test("Nur einmal im aktiven Projekt mit der gespeicherten Version starten",async()=>{
  const projectPath = "C:/Projekt";
  const path = "ü & $/a'b.mjs";
  const file = {text:"alt",revision:"1",size:3,reason:null};
  const doc = new DocumentBuffer(path,file,{
    read:async()=>file,write:async()=>({revision:"2"}),saved:()=>{}
  },()=>{});
  doc.edit("neu");
  const event = await prepareRun(projectPath,doc,()=>true);
  assert.ok(event);
  assert.deepEqual(event.detail,{projectPath,path,language:"javascript"});
  assert.equal(consumeRun(new CustomEvent(event.type,{detail:event.detail}),projectPath),undefined);
  assert.deepEqual(consumeRun(event,projectPath),{path,revision:"2"});
  assert.equal(consumeRun(event,projectPath),undefined);
  const next = await prepareRun(projectPath,doc,()=>true);
  assert.ok(next);
  assert.equal(consumeRun(next,"D:/anderes"),undefined);
});
