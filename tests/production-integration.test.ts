import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { DocumentBuffer } from "../src/editor-documents.ts";

test("Zwei Projekte, gleicher Name, große Datei und externer Konflikt", async t => {
  const root = await mkdtemp(join(tmpdir(), "codlero-qa-"));
  t.after(() => rm(root, { recursive:true, force:true }));
  const name = "Grüße 1.js";
  const large = "ä🙂\r\n".repeat(300000);
  const saves:string[] = [];
  async function open(project:string, initial:string) {
    const dir = join(root, project);
    await mkdir(dir);
    const file = join(dir, name);
    await writeFile(file, initial);
    async function read() {
      const bytes = await readFile(file);
      return { text:bytes.toString(), size:bytes.length, reason:null,
        revision:createHash("sha256").update(bytes).digest("hex") };
    }
    // Realer Datenträger, simulierte Revisionskontrolle der IPC-Schicht.
    const doc = new DocumentBuffer(name, await read(), {
      read,
      async write(path, text, revision) {
        assert.equal(path, name);
        if ((await read()).revision !== revision) throw Error("REVISION_CONFLICT");
        await writeFile(file, text);
        return read();
      },
      saved:() => saves.push(project)
    }, () => {});
    return { doc, read, file };
  }
  const a = await open("Projekt A", large);
  a.doc.edit(large + "lokal");
  const b = await open("Projekt B", "B");
  b.doc.edit("B2");
  await b.doc.save();
  assert.equal((await a.read()).text === large, true);
  await writeFile(a.file, "extern");
  await a.doc.save();
  assert.ok(a.doc.conflict && a.doc.dirty && a.doc.text === large + "lokal");
  assert.equal((await a.read()).text, "extern");
  assert.deepEqual(saves, ["Projekt B"]);
  await a.doc.save(await a.read());
  assert.equal((await a.read()).text === large + "lokal", true);
  assert.equal(a.doc.dirty, false);
  assert.deepEqual(saves, ["Projekt B","Projekt A"]);
  await writeFile(a.file, "neu");
  await a.doc.sync();
  assert.equal(a.doc.text,"neu");
  assert.equal((await b.read()).text,"B2");
});
