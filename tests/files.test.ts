import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type DirEntry,
  coalesce,
  isHeavy,
  keepActive,
  keyAction,
  languageFor,
  languageName,
  formatLines,
  formatSize,
  lineAt,
  lineStarts,
  splitColored,
  splitLines,
  widestLine,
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
  assert.deepEqual(splitLines("a"), ["a"]);
  assert.deepEqual(splitLines("a\nb\n"), ["a\n", "b\n"]);
  assert.deepEqual(splitLines("a\n\n"), ["a\n", "\n"]);
  const lines = splitLines("😀\n\nx\tab");
  const starts = lineStarts(lines);
  assert.deepEqual(starts, [0, 3, 4]);
  assert.deepEqual([2, 3, 4, 8].map((pos) => lineAt(starts, pos)), [0, 1, 2, 2]);
  assert.equal(widestLine(lines), 6);
  assert.equal(formatLines(1), "1 Zeile");
  assert.equal(formatLines(12345), "12.345 Zeilen");
});

test("erhält verschachtelte Syntaxfarben und maskierten Text über Zeilengrenzen", () => {
  const open = '<span class="hljs-string"><span class="hljs-subst">';
  const close = "</span></span>";
  assert.deepEqual(splitColored(open + "&lt;\nx" + close + "\n"), [
    open + "&lt;" + close + "\n",
    open + "x" + close + "\n",
  ]);
});

test("formatiert Größen mit deutschem Dezimaltrennzeichen", () => {
  assert.equal(formatSize(0), "0 Byte");
  assert.equal(formatSize(1023), "1023 Byte");
  assert.equal(formatSize(1024), "1 KB");
  assert.equal(formatSize(1536), "1,5 KB");
  assert.equal(formatSize(1024 ** 2 - 1), "1 MB");
  assert.equal(formatSize(1024 ** 2), "1 MB");
});

test("zeigt lesbare Sprachnamen unabhängig von der Syntaxfarbe", () => {
  assert.equal(languageName("src/index.TSX"), "TypeScript (JSX)");
  assert.equal(languageName("a.b/index.htm"), "HTML");
  assert.equal(languageName(".env.local"), "Umgebungsvariablen");
  assert.equal(languageName("src/Cargo.lock"), "TOML");
  assert.equal(languageName("a.b/LICENSE"), "");
  assert.equal(languageName("a.constructor"), "CONSTRUCTOR-Datei");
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
