import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { bridge, rootFor } from "../../src/workspace/bridge.ts";
import { restore } from "../../src/workspace/state.ts";
import { planImports } from "../../src/workspace/imports.ts";

test("Sitzung dedupliziert Windows-Wurzeln und verwirft Ausbrüche", () => {
  const active = rootFor("C:/Ä").id;
  const data = restore(JSON.stringify({version:1,roots:["C:/Ä","c:/ä/","../x","/a/../b","/b"],active,
    expanded:{[active]:["src","../privat"]}}));
  assert.deepEqual(data.roots, ["C:/Ä","/b"]);
  assert.equal(data.active,active);
  assert.deepEqual(data.expanded[active],["src"]);
  assert.deepEqual(restore("{").roots,[]);
});

test("Navigation, Editorpositionen, synchrone Dirty-Abfrage und getrennte Ereignisse", async t => {
  const win = Object.assign(new EventTarget(), {setTimeout});
  Object.assign(globalThis,{window:win, document:{querySelectorAll:()=>[]}});
  t.after(()=>{Reflect.deleteProperty(globalThis,"window"); Reflect.deleteProperty(globalThis,"document");});
  const controller = new AbortController();
  const a = rootFor("/a"), b = rootFor("/b");
  let active = a.id;
  const events:any[] = [];
  for (const name of ["files-changed","location-changed","workspace-changed"]) {
    win.addEventListener("codlero:"+name, e=>events.push((e as CustomEvent).detail));
  }
  const api = bridge(new Map([[a.id,a],[b.id,b]]),()=>active,(r)=>{active=r.id},controller.signal);
  const emit = (name:string,detail:unknown)=>win.dispatchEvent(new CustomEvent("codlero:"+name,{detail}));
  emit("workspace-request",{});
  assert.equal(events.shift().roots.length,2);
  emit("open-location",{rootId:b.id,path:"../x"});
  assert.equal(active,a.id);
  const loc={rootId:b.id,path:"ü.ts",line:2,column:4};
  emit("open-location",loc);
  assert.equal(active,b.id);
  emit("editor-active",{...loc,projectPath:b.path});
  assert.deepEqual(events.shift(),loc);
  let dirty:string[]|undefined;
  const query = {rootId:b.id,paths:["ü.ts"],respond:(paths:string[])=>{dirty=paths}};
  emit("dirty-query",query);
  assert.equal(dirty,undefined);
  win.addEventListener("codlero:editor-dirty",e=>(e as CustomEvent).detail.respond(["ü.ts"]));
  emit("dirty-query",query);
  assert.deepEqual(dirty,["ü.ts"]);
  for (const projectPath of [a.path,b.path]) {
    api.files({projectPath,path:"ü.ts",kind:"modified"});
    api.files({projectPath,path:"neu.ts",oldPath:"ü.ts",kind:"moved"});
  }
  await new Promise(resolve=>setTimeout(resolve,80));
  assert.deepEqual(events.map(e=>[e.rootId,e.changes.length,e.changes[1].kind]),[[a.id,2,"renamed"],[b.id,2,"renamed"]]);
  controller.abort();
});

test("Importvorschau im temporären Unicode-Projekt bleibt schreibfrei",async t=>{
  const root=await mkdtemp(join(tmpdir(),"codlero-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,"src"));
  const text='// import "./src/ä"\nexport * from "./src/ä";\nimport("./src/ä.js");';
  await writeFile(join(root,"main.ts"),text);
  await writeFile(join(root,"src","ä.ts"),'import "../main";');
  const edits=await planImports("src/ä.ts","neu.ts",async dir=>
    (await readdir(join(root,dir),{withFileTypes:true})).map(e=>({path:dir?dir+"/"+e.name:e.name,name:e.name,isDir:e.isDirectory()})),
    async file=>({text:await readFile(join(root,file),"utf8"),revision:"r1"}));
  assert.equal(edits.length,2);
  assert.equal(edits[0].text,'// import "./src/ä"\nexport * from "./neu";\nimport("./neu.js");');
  assert.equal(edits[1].text,'import "./main";');
  assert.equal(await readFile(join(root,"main.ts"),"utf8"),text);
});
