import test from "node:test";
import assert from "node:assert/strict";
import {
  current,
  patterns,
  selections,
  safeToWrite,
} from "../src/project-search-core.ts";

test("Filter erhalten Alternativen und entfernen leere Einträge", () => {
  assert.deepEqual(patterns(" src/**, **/*.{js,ts},, docs/ "), [
    "src/**",
    "**/*.{js,ts}",
    "docs/",
  ]);
});
test("Alte Nachrichten nach Abbruch, Folgesuche und Projektwechsel verwerfen", () => {
  const scope = { projectPath: "a", requestId: "1" };
  assert.ok(current(scope, scope, "a"));
  assert.ok(!current(null, scope, "a"));
  assert.ok(!current(scope, { ...scope, requestId: "2" }, "a"));
  assert.ok(!current(scope, scope, "b"));
  assert.ok(!current(scope, { ...scope, projectPath: "b" }, "a"));
});
test("Nur Treffer-IDs und Version übertragen", () => {
  const hit = {
    line: 1,
    column: 3,
    endLine: 1,
    endColumn: 4,
    id: "4-5",
    preview: "😀x",
    offset: 2,
    length: 1,
    replacement: null,
  };
  assert.deepEqual(
    selections([{ path: "x", version: "abc", matches: [hit] }]),
    [{ path: "x", version: "abc", matchIds: ["4-5"] }],
  );
});
test("Fehlende Quittung, inaktive Modelle und geöffnete Tabs verhindern das Schreiben", () => {
  const t = new EventTarget();
  const check = (paths: string[] = []) =>
    safeToWrite(t, "C:\\Repo", "src/x.ts", paths);
  assert.equal(check(), false);
  t.addEventListener("codlero:editor-is-open", (e) => {
    (e as CustomEvent).detail.checked = true;
  });
  assert.equal(check(["C:/repo/src/y.ts"]), true);
  assert.equal(check(["c:\\repo\\SRC\\x.ts"]), false);
  t.addEventListener("codlero:editor-is-open", (e) => e.preventDefault());
  assert.equal(check(), false);
});

test("Nur eine ausdrückliche synchrone Quittung gilt für die geprüfte Datei", () => {
  const target = new EventTarget();
  target.addEventListener("codlero:editor-is-open", (event) => {
    const detail = (event as CustomEvent).detail;
    if (detail.projectPath === "repo" && detail.path === "src/a.ts")
      detail.checked = true;
    else detail.checked = "true";
  });
  assert.equal(safeToWrite(target, "repo", "src/a.ts", []), true);
  assert.equal(safeToWrite(target, "repo", "src/b.ts", []), false);
  assert.equal(safeToWrite(target, "other", "src/a.ts", []), false);
});
