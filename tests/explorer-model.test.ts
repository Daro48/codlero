import assert from "node:assert/strict";
import { test } from "node:test";
import { affected, canMove, child, remap, selection, snapshot, topLevel, validName } from "../src/explorer-model.ts";
import { keyAction, keepActive, visibleRows } from "../src/files-tree.ts";

test("Strg schaltet einzelne Einträge um, Shift markiert auch rückwärts", () => {
  const paths = ["a", "a/b", "c", "d"];
  const first = selection(paths, new Set(["a"]), "", "d", true, false);
  assert.deepEqual([...first], ["a", "d"]);
  assert.deepEqual([...selection(paths, first, "", "a", true, false)], ["d"]);
  assert.deepEqual([...selection(paths, first, "c", "a", false, true)], ["a", "a/b", "c"]);
  assert.deepEqual(topLevel(new Set(paths)), ["a", "c", "d"]);
});

test("Projektstamm und Windows-Namen", () => {
  assert.equal(child("", "a"), "a");
  assert.equal(child("a", "b"), "a/b");
  for (const name of ["", "..", "aux.txt", "a.", "a ", "c:", "x/y", "x\\y", "con", "LPT1.md"])
    assert.equal(validName(name), false, name);
  assert.ok(validName(".env"));
  assert.ok(validName("Änderung 2.ts"));
});

test("Keine Verschiebung in sich selbst, den bisherigen Ordner oder aus dem Projekt", () => {
  for (const dir of ["src", "SRC/x", "", "../weg", "/tmp", "C:\\ordner"])
    assert.equal(canMove("src", dir), false, dir);
  assert.ok(canMove("src", "src2"));
  assert.ok(canMove("src/datei", ""));
});

test("Projektzustand erhält Fokus, Auswahl, Scrollposition und Tastaturnavigation", () => {
  const state = snapshot();
  state.expanded.add("src");
  state.active = "src/a";
  state.selected.add(state.active);
  state.top = 120;
  const saved = new Map([["A", state], ["B", snapshot()]]);
  const restored = saved.get("A")!;
  const rows = visibleRows(new Map([
    ["", [{ name: "src", path: "src", isDir: true }]],
    ["src", [{ name: "a", path: "src/a", isDir: false }]],
  ]), restored.expanded);
  assert.equal(restored.top, 120);
  assert.equal(saved.get("B")!.selected.size, 0);
  assert.equal(keepActive(rows, restored.active), "src/a");
  assert.deepEqual(keyAction(rows, restored.active, "Enter"), { type: "open", path: "src/a" });
  assert.deepEqual(keyAction(rows, restored.active, "ArrowLeft"), { type: "focus", path: "src" });
});

test("Änderungen betreffen nur Quell- und Zielordner und verschieben Unterpfade", () => {
  const change = { projectPath: "C:/p", path: "b/y", oldPath: "a/x", kind: "moved" } as const;
  assert.deepEqual(affected(change), ["b", "a"]);
  assert.equal(remap("a/x/f", change), "b/y/f");
  assert.equal(remap("a/xx", change), "a/xx");
  assert.equal(remap("b/y/f", { ...change, kind: "deleted" }), "");
  assert.deepEqual(affected({ ...change, kind: "modified" }), []);
  assert.deepEqual(affected({ projectPath: "p", path: "a", kind: "created" }), [""]);
});
