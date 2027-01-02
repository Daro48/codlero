import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectProjectContext } from "./project-context.mjs";
import { projectTools } from "./ask-reader.mjs";

const request = { query: "calculate", maxFiles: 10, maxChars: 2000 };
async function setup(t) {
  const parent = await mkdtemp(join(tmpdir(), "context-"));
  const root = join(parent, "project");
  await mkdir(root);
  t.after(() => rm(parent, { recursive: true, force: true }));
  return {
    root, parent,
    put: (name, text) => writeFile(join(root, name), text),
    find: (args, signal) => collectProjectContext(root, { ...request, ...args }, signal),
  };
}

test("Definition, Referenz, Import in beide Richtungen und Budgets", async t => {
  const { put, find } = await setup(t);
  await put("math.ts", "\n\n\n\nexport function calculate() {}");
  await put("main.ts", "import { calculate } from './math.js';\ncalculate()");
  const { sources } = await find();
  assert.deepEqual(sources.map(s => s.kind), ["symbol", "reference"]);
  assert.ok(sources[0].score > sources[1].score);
  assert.match(sources[0].reason, /Heuristisch/);
  assert.equal(sources[0].endLine, 5);
  for (const activePath of ["math.ts", "main.ts"]) {
    const { sources } = await find({ activePath, query: "" });
    assert.equal(sources[1].kind, "dependency");
  }
  const short = await find({ maxChars: 9, maxFiles: 1 });
  assert.equal(short.sources.length, 1);
  assert.ok(short.sources[0].text.length <= 9 && short.truncated);
});

test("Änderung, Umbenennung, Löschung und getrennte Projekte", async t => {
  const a = await setup(t), b = await setup(t);
  await a.put("m.py", "def calculate(): pass");
  await b.put("m.py", "def unrelated(): pass");
  assert.equal((await a.find()).sources.length, 1);
  assert.equal((await b.find()).sources.length, 0);
  await a.put("m.py", "def changed(): pass");
  assert.equal((await a.find()).sources.length, 0);
  await rename(join(a.root, "m.py"), join(a.root, "n.py"));
  assert.equal((await a.find({ query: "changed" })).sources[0].path, "n.py");
  await rm(join(a.root, "n.py"));
  assert.equal((await a.find({ query: "changed" })).sources.length, 0);
});

test("Projektgrenzen, sensible und generierte Dateien, explizites Lesen", async t => {
  const { root, parent, put } = await setup(t);
  await writeFile(join(parent, "outside"), "calculate");
  await symlink(parent, join(root, "link"), "junction");
  await mkdir(join(root, "dist"));
  await put("dist/a.js", "calculate");
  await put(".env", "calculate");
  await put("settings.ts", "const apiKey = 'calculate'");
  await put("a.bin", "calculate\0");
  const controller = new AbortController();
  const tools = projectTools(root, controller.signal);
  const tool = tools.project_context;
  assert.ok(tool.annotations.readOnlyHint);
  const paths = ["../outside", "link/outside", join(parent, "outside"), ".env", "dist/a.js"];
  assert.deepEqual(JSON.parse(await tool.execute({ ...request, paths })).sources, []);
  assert.equal(JSON.parse(await tools.read_project.execute({ path: ".env" })).text, "calculate");
  controller.abort();
  await assert.rejects(tool.execute(request), { name: "AbortError" });
});

test("Große Projekte schrittweise durchsuchen und Abbruch verarbeiten", async t => {
  const { put, find } = await setup(t);
  for (let i = 0; i < 215; i++) await put(i + ".rs", "fn calculate() {}");
  const stop = new AbortController();
  const pending = find({}, stop.signal);
  stop.abort();
  await assert.rejects(pending, { name: "AbortError" });
  const first = await find({ maxFiles: 32 });
  assert.ok(first.truncated && first.sources.length > 0 && first.sources.length <= 32);
  const next = await find({ paths: ["214.rs"], maxChars: 25 });
  assert.equal(next.sources[0].path, "214.rs");
  assert.ok(next.sources.reduce((n, s) => n + s.text.length, 0) <= 25);
});

test("Fortschritt ohne Fokus, neue Dateien und veraltete Treffer im Teilindex", async t => {
  const { root, put, find } = await setup(t);
  await mkdir(join(root, "sub"));
  for (let i = 0; i < 200; i++) await put(i + ".js", "const value = 1");
  await put("sub/late.js", "function calculate() {}");
  assert.deepEqual((await find()).sources, []);
  // Langsame Dateisysteme erreichen das Zeitbudget vor dem Dateilimit.
  async function untilHit(expected) {
    for (let i = 0; i < 32; i++) {
      const result = await find();
      if (result.sources.length) {
        assert.deepEqual(result.sources.map(s => s.path), [expected]);
        return;
      }
      assert.ok(result.truncated);
    }
    assert.fail("Kein Fortschritt bis " + expected);
  }
  await untilHit("sub/late.js");
  await put("sub/late.js", "function unrelated() {}");
  await put("sub/new.js", "function calculate() {}");
  assert.deepEqual((await find()).sources, []);
  await untilHit("sub/new.js");
});

test("Parallele Anfragen erhalten jeweils ihren eigenen Fokus", async t => {
  const { put, find } = await setup(t);
  const files = ["a.ts", "b.ts", "c.ts"];
  for (const file of files) await put(file, "const x = 1; export function größe() {}");
  const results = await Promise.all(files.map(activePath => find({ activePath, query: "größe", maxFiles: 1 })));
  assert.deepEqual(results.map(r => r.sources[0].path), files);
  assert.ok(results.every(r => r.sources[0].kind === "symbol"));
});

test("Projektwechsel unter demselben Namen sperrt die alte Werkzeugsitzung", async t => {
  const { root, parent, put, find } = await setup(t);
  await put("old.ts", "calculate()");
  const tools = projectTools(root);
  await tools.project_context.execute(request);
  await rename(root, join(parent, "old"));
  await mkdir(root);
  await put("new.ts", "calculate()");
  await assert.rejects(tools.project_context.execute(request));
  await assert.rejects(tools.read_project.execute({ path: "new.ts" }));
  assert.deepEqual((await find()).sources.map(s => s.path), ["new.ts"]);
});

test("Junction ersetzt indizierten Ordner, sensible und übergroße Inhalte bleiben draußen", async t => {
  const { root, parent, put, find } = await setup(t);
  await mkdir(join(root, "sub"));
  await put("sub/a.js", "calculate()");
  assert.equal((await find()).sources.length, 1);
  await rename(join(root, "sub"), join(parent, "external"));
  await symlink(join(parent, "external"), join(root, "sub"), "junction");
  await put("log.txt", "calculate Bearer abcdef123456");
  await put("large.js", "calculate" + " ".repeat(131072));
  assert.deepEqual((await find({ activePath: "sub/a.js" })).sources, []);
  await assert.rejects(find({ paths: [null] }), /Ungültig/);
});

test("Python-Paket und Rust-Modul als Abhängigkeiten", async t => {
  const { root, put, find } = await setup(t);
  await mkdir(join(root, "pkg"));
  await put("pkg/__init__.py", "def foo(): pass");
  await put("app.py", "from pkg import foo");
  await put("main.rs", "mod utils;");
  await put("utils.rs", "pub fn foo() {}");
  for (const [activePath, target] of [["app.py", "pkg/__init__.py"], ["main.rs", "utils.rs"]]) {
    const { sources } = await find({ activePath, query: "" });
    assert.equal(sources[1].path, target);
    assert.equal(sources[1].kind, "dependency");
  }
});
