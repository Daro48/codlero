import test from "node:test";
import assert from "node:assert/strict";
import { DocumentBuffer } from "../src/editor-documents.ts";
import { ProjectState, projectCache } from "../src/editor-state.ts";
import { prepareRun } from "../src/editor-run.ts";
import { consumeRun } from "../src/terminal-run.ts";

const project = "C:\\QA Projekte\\Grüße";
const path = "src/Über mich.js";
const file = (text:string) => ({text, revision:text, size:text.length, reason:null});

test("Projektwechsel während Speichern verwirft Terminalaktion und wartenden Schreibauftrag", async () => {
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const writes:string[] = [];
  let active = project;
  let saved = 0;
  const doc = new DocumentBuffer(path, file("alt"), {
    read:async () => file("alt"),
    async write(_, text) {
      writes.push(text);
      started.resolve();
      await finish.promise;
      return file(text);
    },
    saved:() => saved++
  }, () => {});
  doc.edit("eins");
  const event = prepareRun(project, doc, () => active === project);
  await started.promise;
  doc.edit("zwei");
  const pending = doc.save();
  active = "D:\\QA";
  doc.invalidate();
  finish.resolve();
  await pending;
  assert.equal(await event, undefined);
  assert.deepEqual(writes, ["eins"]);
  assert.equal(saved, 0);
  assert.ok(doc.dirty && doc.text === "zwei" && !doc.savedRevision);
});

test("Spätes Neuladen schützt neue Eingabe bis zum bewussten Verwerfen", async () => {
  const read = Promise.withResolvers<ReturnType<typeof file>>();
  const applied:string[] = [];
  const doc = new DocumentBuffer(path, file("alt"), {
    read:() => read.promise, write:async () => { throw Error("unerwartet"); }, saved:() => {}
  }, text => applied.push(text));
  doc.edit("Entwurf");
  const reload = doc.sync(true);
  doc.edit("neuer Entwurf");
  read.resolve(file("extern"));
  await reload;
  assert.ok(doc.conflict && doc.dirty && doc.text === "neuer Entwurf");
  assert.equal(await prepareRun(project, doc, () => true), undefined);
  assert.deepEqual(applied, []);
  await doc.sync(true);
  assert.deepEqual(applied, ["extern"]);
  assert.equal(doc.dirty, false);
  const event = await prepareRun(project, doc, () => true);
  assert.ok(event);
  assert.deepEqual(consumeRun(event, project), {path, revision:"extern"});
  assert.equal(consumeRun(event, project), undefined);
});

test("Windows-Projekt und UNC-Pfad trennen Tabs und wiederhergestellte Positionen", () => {
  const cache = projectCache(() => new ProjectState());
  const a = cache.get(project);
  a.tabs.open(path, 0, true);
  a.selected[0] = path;
  const pos = {line:91, column:8, top:320, left:5};
  a.positions[0].set(path, pos);
  assert.deepEqual(cache.get("\\\\server\\share\\QA").tabs.paths, []);
  const data = JSON.parse(cache.get(project).snapshot());
  data.paths.push("C:\\Windows\\a.js", "../a.js", "//server/share/a.js");
  const restored = ProjectState.restore(JSON.stringify(data));
  assert.deepEqual(restored.tabs.paths, [path]);
  assert.ok(restored.tabs.pinned.has(path));
  assert.equal(restored.selected[0], path);
  assert.deepEqual(restored.positions[0].get(path), pos);
  assert.deepEqual(ProjectState.restore("{").tabs.paths, []);
});
