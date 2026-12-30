import test from "node:test";
import assert from "node:assert/strict";
import {DocumentBuffer,type StorageIO} from "../src/editor-documents.ts";
import {projectCache} from "../src/editor-state.ts";

const file = (text:string,revision = "1")=>({text,revision,reason:null,size:text.length});
function setup(overrides:Partial<StorageIO> = {},revision = "1") {
  const events:string[] = [];
  const doc = new DocumentBuffer("a",file("alt",revision),{
    read:async()=>file("extern","2"),
    write:async(path,text,expected)=>{ events.push([path,text,expected].join("/")); return {revision:"2"}; },
    saved:path=>events.push("saved/"+path),
    ...overrides
  },text=>events.push("reload/"+text));
  return {doc,events};
}

test("Änderungen während des Schreibens bleiben dirty, Folgeauftrag nutzt neue Revision",async()=>{
  const wait = Promise.withResolvers<{revision:string}>();
  const writes:string[] = [];
  const {doc,events} = setup({write:async(_,text,expected)=>{
    writes.push(text+expected);
    return expected === "1" ? wait.promise : {revision:"3"};
  }});
  doc.edit("eins");
  const save = doc.save();
  await Promise.resolve();
  doc.edit("zwei");
  wait.resolve({revision:"2"});
  await save;
  assert.equal(doc.dirty,true);
  await Promise.all([doc.save(),doc.save()]);
  assert.deepEqual(writes,["eins1","zwei2"]);
  assert.deepEqual(events,["saved/a","saved/a"]);
  assert.equal(doc.dirty,false);
  doc.edit("neu");
  doc.edit("zwei");
  assert.equal(doc.dirty,false);
});

test("Ohne Revision und bei Konflikt kein blindes Speichern",async()=>{
  const {doc,events} = setup({},"");
  doc.edit("neu");
  await doc.save();
  assert.ok(doc.issue);
  assert.deepEqual(events,[]);
  let calls = 0;
  const conflict = setup({write:async()=>{calls++; throw Error("REVISION_CONFLICT: neu");}});
  conflict.doc.edit("lokal");
  await conflict.doc.save();
  await conflict.doc.save();
  assert.equal(calls,1);
  assert.equal(conflict.doc.conflict,true);
  assert.equal(conflict.doc.dirty,true);
  assert.deepEqual(conflict.events,[]);
});

test("Externe Änderung aktualisiert nur saubere Dokumente oder nach Verwerfen",async()=>{
  const clean = setup();
  await clean.doc.sync();
  assert.equal(clean.doc.text,"extern");
  assert.deepEqual(clean.events,["reload/extern"]);
  const {doc,events} = setup();
  doc.edit("lokal");
  await doc.sync();
  await doc.save();
  assert.equal(doc.text,"lokal");
  assert.deepEqual(events,[]);
  await doc.sync(true);
  assert.equal(doc.text,"extern");
  assert.equal(doc.dirty,false);
});

test("Eingabe nach Bestätigung bleibt auch bei verzögertem Lesen erhalten",async()=>{
  const {doc} = setup();
  doc.edit("eins");
  const sync = doc.sync(true);
  doc.edit("zwei");
  await sync;
  assert.equal(doc.text,"zwei");
  assert.ok(doc.conflict);
});

test("Verschieben invalidiert verspätete Antwort, Löschen sperrt Schreiben",async()=>{
  const {doc,events} = setup({read:async()=>file("alt","3")});
  doc.edit("lokal");
  const sync = doc.sync();
  await Promise.resolve();
  doc.invalidate();
  doc.path = "neu";
  await sync;
  await doc.sync();
  await doc.save();
  assert.deepEqual(events,["neu/lokal/3","saved/neu"]);
  doc.edit("weitere");
  doc.invalidate("Gelöscht");
  await doc.save();
  assert.ok(doc.dirty);
  assert.equal(events.length,2);
});

test("Projektwechsel trennt gleichnamige Dateien und erhält ungespeicherte Eingaben",()=>{
  const cache = projectCache(()=>setup().doc);
  cache.get("eins").edit("ungespeichert");
  assert.ok(!cache.get("zwei").dirty);
  assert.equal(cache.get("eins").text,"ungespeichert");
});
