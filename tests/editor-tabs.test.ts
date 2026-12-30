import test from "node:test";
import assert from "node:assert/strict";
import {Tabs, validPath, movedPath} from "../src/editor-tabs.ts";
import {ProjectState, projectCache} from "../src/editor-state.ts";

test("Anheften begrenzt Verschieben auf die eigene Gruppe",()=>{
  const tabs = new Tabs();
  for (const name of ["a","b","c","d"]) tabs.open(name);
  tabs.pin("c");
  tabs.move("d",0);
  tabs.move("c",3);
  assert.deepEqual(tabs.paths,["c","d","a","b"]);
  tabs.close("c");
  assert.equal(tabs.reopen(),"c");
  assert.ok(tabs.pinned.has("c"));
  tabs.pin("c");
  tabs.move("c",3);
  assert.deepEqual(tabs.paths,["d","a","b","c"]);
});

test("Gleiche Dateinamen haben unterscheidbare Titel",()=>{
  const tabs = new Tabs();
  const names = ["main.ts","src/main.ts","a/src/main.ts","b/src/main.ts"];
  names.forEach(path=>tabs.open(path));
  assert.equal(new Set(names.map(path=>tabs.title(path))).size,names.length);
  for (const path of ["../a","a//b","C:/test","/test","a\\b"]) assert.equal(validPath(path),false);
  assert.equal(movedPath("src/a.ts","src","app"),"app/a.ts");
  assert.equal(movedPath("src2/a.ts","src","app"),"src2/a.ts");
});

test("Projektwechsel bewahrt getrennte Ansichten, persistiert keine Monaco-Beiträge",()=>{
  const cache = projectCache(()=>new ProjectState());
  const state = cache.get("eins");
  state.tabs.open("a");
  state.tabs.open("b",0,true);
  state.direction = "horizontal";
  state.selected = ["a","b"];
  state.active = 1;
  state.ratio = 68;
  state.positions[1].set("b",{line:4,column:7,top:123,left:9,view:{contributionsState:{secret:"Quelltext"}}});
  assert.deepEqual(cache.get("zwei").tabs.paths,[]);
  assert.equal(cache.get("eins"),state);
  const raw = state.snapshot();
  assert.ok(!raw.includes("Quelltext"));
  const restored = ProjectState.restore(raw);
  assert.equal(restored.snapshot(),raw);
});
