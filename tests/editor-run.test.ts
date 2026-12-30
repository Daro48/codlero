import test from "node:test";
import assert from "node:assert/strict";
import { DocumentBuffer } from "../src/editor-documents.ts";
import { languageFor, prepareRun } from "../src/editor-run.ts";

test("Nur unterstützte relative Dateipfade", () => {
  for (const ext of ["js","mjs","cjs","JS"]) {
    assert.equal(languageFor("ä b/it's & $(test)/-name." + ext),"javascript");
  }
  assert.equal(languageFor("ordner/test.PY"),"python");
  for (const path of ["../a.py","/a.js","C:/a.js","a.py.txt","a.ts","a.cmd","a.js/","x\\y.py"]) {
    assert.equal(languageFor(path),undefined);
  }
});

for (const reason of ["Schreibfehler","REVISION_CONFLICT","Projektwechsel","Bearbeitung"]) {
  test("Kein Start bei " + reason, async () => {
    let active = true;
    const file = {text:"alt",revision:"1",size:3,reason:null};
    const doc = new DocumentBuffer("main.py",file,{
      read:async()=>file,
      write:async()=>{
        if (reason === "Projektwechsel") active = false;
        else if (reason === "Bearbeitung") doc.edit("noch neuer");
        else throw Error(reason);
        return {revision:"2"};
      },
      saved:()=>{}
    },()=>{});
    doc.edit("neu");
    assert.equal(await prepareRun("C:/projekt",doc,()=>active),undefined);
  });
}
