import test from "node:test";
import assert from "node:assert/strict";
import { absolutePath, languageFor, ModelPool } from "../src/editor-monaco-models.ts";

test("Absolute Pfade bleiben bis Uri.file unkodiert", () => {
  for (const projectPath of ["C:\\Repo\\", "c:/Repo", "\\\\?\\C:\\Repo"]) {
    assert.equal(absolutePath({ projectPath, path: "./src/../ä %23#?.ts" }), "c:/Repo/ä %23#?.ts");
  }
  assert.equal(absolutePath({ projectPath: "\\\\Server\\Share\\Repo", path: "a" }), "//server/share/Repo/a");
  assert.equal(absolutePath({ projectPath: "/", path: "src//x" }), "/src/x");
});

test("Dokument darf das Projekt nicht verlassen", () => {
  for (const path of ["", ".", "../x", "a/../../x", "/x", "D:\\x", "\\\\server\\x", "x\0"]) {
    assert.throws(() => absolutePath({ projectPath: "/repo", path }));
  }
  assert.throws(() => absolutePath({ projectPath: "relativ", path: "x" }));
});

test("Sprachzuordnung berücksichtigt Dateinamen und längste Endung", () => {
  const languages = [
    { id: "javascript", extensions: [".js"] },
    { id: "python", extensions: [".py"] },
    { id: "dockerfile", filenames: ["Dockerfile"] },
    { id: "special", extensions: [".config.py"] },
  ];
  for (const [file, id] of Object.entries({
    "src/x.TSX": "typescript", "app.mts": "typescript", "a.cjs": "javascript",
    "foo.JSX": "javascript", "Dockerfile": "dockerfile", "a.PY": "python",
    "app.config.py": "special", "settings.jsonc": "json",
  })) assert.equal(languageFor(file, languages), id);
  assert.equal(languageFor("unknown", languages), undefined);
});

function model() {
  return {
    attached: false, disposed: false,
    dispose() { this.disposed = true; },
    isDisposed() { return this.disposed; },
    isAttachedToEditor() { return this.attached; },
  };
}

test("Geteiltes Modell behält Inhalt und lebt bis zur letzten Freigabe", () => {
  const pool = new ModelPool<ReturnType<typeof model>>();
  const first = pool.acquire("a", null, model);
  const second = pool.acquire("a", first, () => assert.fail("Modell erneut erstellt"));
  assert.equal(first, second);
  first.attached = true;
  pool.release("a", first);
  assert.throws(() => pool.release("a", second));
  assert.equal(first.disposed, false);
  first.attached = false;
  pool.release("a", second);
  assert.equal(first.disposed, true);
  const next = pool.acquire("a", null, model);
  pool.release("a", first);
  assert.notEqual(first, next);
  assert.equal(next.disposed, false);
});

test("Fremde Modelle bleiben nach Freigabe erhalten", () => {
  const pool = new ModelPool<ReturnType<typeof model>>();
  const other = model();
  assert.equal(pool.acquire("a", other, model), other);
  pool.release("a", other);
  assert.equal(other.disposed, false);
});
