import { test } from "node:test";
import assert from "node:assert/strict";
import { ProjectState } from "../src/editor-state.ts";
import { visible, releasable, titles } from "../src/editor-performance.ts";
import { trackView, getActiveEditor } from "../src/editor-monaco-runtime.ts";

test("Large session, split and duplicate labels",()=>{
  const state = new ProjectState();
  const paths = state.tabs.paths = Array.from({length:3000},(_,i)=>"dir"+i+"/"+(i%2 ? "index" : i)+".ts");
  state.selected = paths.slice(0,2);
  const restored = ProjectState.restore(state.snapshot());
  assert.deepEqual([...visible(restored)],[paths[0]]);
  restored.direction = "vertical";
  assert.deepEqual([...visible(restored)],paths.slice(0,2));
  restored.selected[1] = paths[0];
  assert.equal(visible(restored).size,1);
  const t = performance.now();
  const legacy = paths.map(p=>state.tabs.title(p));
  const mid = performance.now();
  const labels = titles(paths);
  console.log("Labels ms old/new",mid-t,performance.now()-mid);
  assert.deepEqual(labels,legacy);
});

test("Release only unused clean buffers",()=>{
  const clean = {dirty:false,busy:0,issue:"",conflict:false};
  assert.ok(releasable(clean));
  for (const change of [{dirty:true},{busy:1},{issue:"IO"},{conflict:true}])
    assert.equal(releasable({...clean,...change}),false);
});

test("Split falls back to remaining view and removes focus listeners",()=>{
  let removed = 0;
  const listen = ()=>({dispose(){removed++;}});
  const view = ()=>({onDidFocusEditorText:listen,onDidFocusEditorWidget:listen,
    onDidDispose(fn){this.close = fn;}});
  const a = view(), b = view();
  trackView(a); trackView(b);
  assert.equal(getActiveEditor(),a);
  a.close();
  assert.equal(getActiveEditor(),b);
  b.close();
  assert.equal(getActiveEditor(),null);
  assert.equal(removed,4);
});
