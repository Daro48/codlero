import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type DirEntry,
  coalesce,
  isHeavy,
  keepActive,
  keyAction,
  languageFor,
  lineNumbers,
  parentOf,
  visibleRows,
} from "../src/files-tree.ts";

const entry = (path: string, isDir = false): DirEntry => ({ name: path.split("/").at(-1)!, path, isDir });

const folders = new Map([
  ["", [entry("src", true), entry("tests", true), entry("a.txt")]],
  ["src", [entry("src/lib", true), entry("src/main.ts")]],
  ["src/lib", [entry("src/lib/x.ts")]],
]);
const rows = visibleRows(folders, new Set(["src"]));
const paths = (expanded: string[]) => visibleRows(folders, new Set(expanded)).map(({ path }) => path);

test("zeigt nur den Inhalt aufgeklappter Ordner", () => {
  assert.deepEqual(paths([]), ["src", "tests", "a.txt"]);
  assert.deepEqual(paths(["src"]), ["src", "src/lib", "src/main.ts", "tests", "a.txt"]);
  // Ein offener Ordner in einem zugeklappten bleibt verborgen.
  assert.deepEqual(paths(["src/lib"]), ["src", "tests", "a.txt"]);
  // Noch nicht geladen: aufgeklappt, aber ohne Inhalt.
  assert.deepEqual(paths(["tests"]), ["src", "tests", "a.txt"]);

  const { level, position, siblings, expanded } = rows[2];
  assert.deepEqual({ level, position, siblings, expanded }, { level: 2, position: 2, siblings: 2, expanded: false });
});

test("Pfeiltasten bewegen sich durch den Baum", () => {
  const press = (active: string, key: string) => keyAction(rows, active, key);
  assert.deepEqual(press("src", "ArrowDown"), { type: "focus", path: "src/lib" });
  assert.deepEqual(press("src", "ArrowUp"), { type: "focus", path: "src" });
  assert.deepEqual(press("a.txt", "ArrowDown"), { type: "focus", path: "a.txt" });
  assert.deepEqual(press("src", "End"), { type: "focus", path: "a.txt" });
  assert.deepEqual(press("a.txt", "Home"), { type: "focus", path: "src" });

  assert.deepEqual(press("tests", "ArrowRight"), { type: "expand", path: "tests" });
  assert.deepEqual(press("src", "ArrowRight"), { type: "focus", path: "src/lib" });
  assert.deepEqual(press("a.txt", "ArrowRight"), { type: "focus", path: "a.txt" });
  assert.deepEqual(press("src", "ArrowLeft"), { type: "collapse", path: "src" });
  assert.deepEqual(press("src/main.ts", "ArrowLeft"), { type: "focus", path: "src" });
  assert.deepEqual(press("a.txt", "ArrowLeft"), { type: "focus", path: "a.txt" });
});

test("Enter öffnet Dateien und klappt Ordner auf und zu", () => {
  assert.deepEqual(keyAction(rows, "a.txt", "Enter"), { type: "open", path: "a.txt" });
  assert.deepEqual(keyAction(rows, "tests", "Enter"), { type: "expand", path: "tests" });
  assert.deepEqual(keyAction(rows, "src", " "), { type: "collapse", path: "src" });
  assert.equal(keyAction(rows, "a.txt", "x"), null);
  assert.equal(keyAction([], "", "Enter"), null);
});

test("verschwindet die aktive Zeile, rückt der Ordner darüber nach", () => {
  assert.equal(keepActive(rows, "src/main.ts"), "src/main.ts");
  assert.equal(keepActive(rows, "src/weg/tief.ts"), "src");
  assert.equal(keepActive(rows, "weg.txt"), "src");
  assert.equal(keepActive([], "weg.txt"), "");
  assert.equal(parentOf("a.txt"), "");
});

test("erkennt Sprache und große Ordner", () => {
  assert.equal(languageFor("src/main.ts"), "ts");
  assert.equal(languageFor("Übung/INDEX.HTM"), "xml");
  assert.equal(languageFor("a.b/Makefile"), "makefile");
  assert.equal(languageFor(".env.local"), "ini");
  assert.equal(languageFor("a.b/LICENSE"), "");
  assert.ok(isHeavy(entry("web/node_modules", true)));
  assert.ok(!isHeavy(entry("target")));
});

test("zählt die Zeilen wie ein Editor", () => {
  assert.equal(lineNumbers("a"), "1");
  assert.equal(lineNumbers("a\nb\n"), "1\n2");
  assert.equal(lineNumbers("a\n\n"), "1\n2");
});

test("fasst überlappende Aufrufe zusammen", async () => {
  let calls = 0;
  let release = () => {};
  const run = coalesce(() => {
    calls++;
    return new Promise<void>((resolve) => (release = resolve));
  });
  const first = run();
  void run();
  void run();
  assert.equal(calls, 1);
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 2);
  release();
  await first;
  assert.equal(calls, 2);
  void run();
  assert.equal(calls, 3);
});
