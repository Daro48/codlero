import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Script } from "node:vm";
import { projectTools } from "./ask-reader.mjs";

async function setup(t) {
  const parent = await mkdtemp(join(tmpdir(), "ask-reader-"));
  const root = join(parent, "project");
  await mkdir(root);
  const controller = new AbortController();
  t.after(async () => {
    controller.abort();
    await rm(parent, { recursive: true, force: true });
  });
  const tools = projectTools(root, controller.signal);
  const call = async (name, args, signal) => JSON.parse(await tools[name + "_project"].execute(args, { signal }));
  async function all(name, args) {
    const items = [];
    while (args) {
      const page = await call(name, args);
      items.push(...page.items);
      args = page.next;
    }
    return items;
  }
  return { root, parent, call, all };
}

test("Große UTF-8-Datei, lange Zeile und Abschnittsgrenzen bleiben vollständig", async t => {
  const { root, call, all } = await setup(t);
  const path = ".text";
  const content = "x".repeat(16383) + "🌍".repeat(140000) + "\r\nÖl\nEnde";
  await writeFile(join(root, path), content);
  assert.equal((await call("stat", { path })).size, Buffer.byteLength(content));
  let args = { path }, result = "";
  while (args) {
    const page = await call("read", args);
    result += page.text;
    args = page.next;
  }
  assert.equal(result, content);
  assert.equal((await call("read", { path, startLine: 2, endLine: 2 })).text, "Öl\n");
  const hits = await all("search", { query: "^öl$", ignoreCase: true, regex: true });
  assert.equal(hits.find(hit => hit.preview)?.line, 2);
  assert.equal(await readFile(join(root, path), "utf8"), content);
});

test("Verankerte Literale umgehen die VM, Backtracking bleibt begrenzt", async t => {
  const { root, all } = await setup(t);
  const run = t.mock.method(Script.prototype, "runInContext");
  const path = "text";
  await writeFile(join(root, path), "a".repeat(65535) + "🙂Öl\r\n🙂Öl\n");
  const hits = await all("search", { query: "^🙂öl$", regex: true, ignoreCase: true });
  assert.deepEqual(hits.filter(hit => hit.preview).map(hit => hit.line), [2]);
  assert.equal(run.mock.callCount(), 0);

  await writeFile(join(root, path), "a".repeat(100) + "!");
  await assert.rejects(all("search", { query: "^(a+)+$", regex: true }), /ERR_SCRIPT_EXECUTION_TIMEOUT/);
  assert.equal(run.mock.calls[0].arguments[1].timeout, 100);
});

test("Zeilenanfang mit Emoji an einer Blockgrenze", async t => {
  const { root, call } = await setup(t);
  const path = "unicode";
  await writeFile(join(root, path), "a".repeat(16382) + "\n🌍\nEnde");
  const page = await call("read", { path, startLine: 2, endLine: 2 });
  assert.equal(page.text, "🌍\n");
  assert.equal(page.next, null);
});

test("Verzeichnis über 500 Einträge und rekursive Suche inklusive versteckter Dateien", async t => {
  const { root, call, all } = await setup(t);
  for (let i = 0; i < 505; i++) await writeFile(join(root, String(i)), "");
  await mkdir(join(root, ".intern"));
  await writeFile(join(root, ".intern", "ä.txt"), "Hallo\nTreffer\nTreffer");
  const before = await readdir(root);
  assert.deepEqual((await all("list", { limit: 37 })).map(item => item.path).sort(), before.sort());
  assert.equal((await all("find", { query: "ä.txt" }))[0].path, ".intern/ä.txt");
  assert.deepEqual((await all("search", { query: "Treffer", limit: 1 })).map(hit => hit.line), [2, 3]);
  await assert.rejects(call("read", { path: "1", write: "neu" }));
  assert.deepEqual(await readdir(root), before);
  const stop = new AbortController();
  const running = call("search", { query: "nicht vorhanden" }, stop.signal);
  stop.abort();
  await assert.rejects(running, { name: "AbortError" });
});

test("Binärdaten, Pfadwechsel und externe Junctions", async t => {
  const { root, parent, call, all } = await setup(t);
  await writeFile(join(parent, "outside"), "privat");
  await symlink(parent, join(root, "link"), "junction");
  for (const path of ["../outside", "link/outside", join(parent, "outside")]) {
    for (const name of ["read", "stat", "find", "search", "list"]) {
      await assert.rejects(call(name, { path, ...(["find", "search"].includes(name) ? { query: "privat" } : {}) }));
    }
  }
  await writeFile(join(root, "bin"), Buffer.from([0, 255]));
  await assert.rejects(call("read", { path: "bin" }), /base64/);
  assert.equal((await call("read", { path: "bin", base64: true })).base64, "AP8=");
  assert.ok((await all("search", { query: "privat" })).every(item => !item.preview));
});
