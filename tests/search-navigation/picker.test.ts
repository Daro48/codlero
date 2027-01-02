import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as history from "../../src/navigation/history.ts";
import * as core from "../../src/project-search-core.ts";

class ElementDouble extends EventTarget {
  children = [];
  nodes = new Map();
  open = false;
  setAttribute() {}
  focus() {}
  scrollIntoView() {}
  remove() {}
  prepend(node) { this.children.unshift(node); }
  append(node) { this.children.push(node); }
  replaceChildren(...nodes) { this.children = nodes; }
  get childNodes() { return this.children; }
  querySelector(key) {
    if (!this.nodes.has(key)) this.nodes.set(key, new ElementDouble());
    return this.nodes.get(key);
  }
  querySelectorAll() {
    if (!this.children.length) this.children = Array.from({length: 4}, () => new ElementDouble());
    return this.children;
  }
  showModal() { this.open = true; }
  close() { this.open = false; this.onclose(); }
}

test("Quick Open ignores late blocks, breadcrumbs scope paths and symbols invoke Monaco", async () => {
  const panel = new ElementDouble();
  const body = new ElementDouble();
  const win = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
  const calls = [], locations = [];
  win.addEventListener("codlero:open-location", e => locations.push(e.detail));
  const bridge = {
    Channel: class {},
    invoke: async (name, args) => { if (name === "project_search_start") calls.push(args); },
  };
  let action;
  const editor = { getActiveEditor: () => ({
    focus() {},
    getAction: id => ({ isSupported: () => true, run: () => { action = id; } }),
  }) };
  const source = readFileSync(new URL("../../src/navigation/picker.ts", import.meta.url), "utf8");
  const js = ts.transpile(source, { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 });
  const api = {};
  new Function("exports", "require", "window", "document", js)(api, name => ({
    "@tauri-apps/api/core": bridge, "../project-search-core": core, "./history": history,
    "../editor-api.ts": editor,
  })[name], win, { body, createElement: () => new ElementDouble() });
  const controller = new AbortController();
  const nav = api.navigation(panel, () => ["a","b"].map(id => ({ id, path: "/" + id, name: id })),
    () => false, controller.signal);
  const [toolbar] = panel.children;
  const [back, forward, quick, symbols] = toolbar.children;
  const [dialog] = body.children;
  const send = (i, ...paths) => calls[i].onEvent.onmessage({
    ...calls[i].request, kind: "done", files: paths.map(path => ({ path })),
  });
  quick.onclick();
  quick.onclick();
  send(0, "old/main.ts");
  send(3, "src/main.ts");
  send(2, "other.ts");
  const input = dialog.querySelector("input");
  input.value = "main";
  input.oninput();
  const list = dialog.querySelector(".ps-list");
  assert.deepEqual(list.children.map(b => b.textContent), ["b / src/main.ts"]);
  list.children[0].onclick();
  assert.equal(locations.at(-1).rootId, "b");
  const crumb = toolbar.querySelector(".ps-crumb");
  assert.deepEqual(crumb.children.map(n => n.textContent ?? n), ["b", " › ", "src", " › ", "main.ts"]);
  crumb.children[2].onclick();
  assert.equal(calls.length, 5);
  send(4, "src/file.ts", "else/file.ts");
  input.oninput();
  assert.deepEqual(list.children.map(b => b.textContent), ["b / src/file.ts"]);
  dialog.close();
  nav.go({ rootId: "a", path: "other.ts" });
  back.onclick();
  forward.onclick();
  assert.deepEqual(locations.map(p => p.rootId), ["b", "a", "b", "a"]);
  await symbols.onclick();
  assert.equal(action, "editor.action.quickOutline");
  controller.abort();
});
