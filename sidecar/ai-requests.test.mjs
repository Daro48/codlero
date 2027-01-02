import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequests } from "./ai-requests.mjs";
import { createHost } from "./host.mjs";

const cwd = import.meta.dirname;
const docs = ["host.mjs", "codex.mjs"].map((path, i) => ({ path, text: "Entwurf " + i, version: 1 }));
const input = { kind: "edit", path: docs[0].path, language: "js", prefix: docs[0].text,
  version: 1, suffix: "", documents: docs };
const edits = docs.map(({ path, text }) => ({ path, before: text, after: text + "!" }));
const command = { type: "aiRequest", agent: "w/ai-1", cwd, input, model: { id: "openai:codex" } };

async function submit(input, response) {
  const events = [], calls = [];
  const host = createHost({ sdk: {}, emit: e => events.push(e),
    async runCodex(cmd, emit, approve, signal, tools) {
      calls.push({ cmd, tools, decision: await approve() });
      emit({ type: "text", text: typeof response === "string" ? response : JSON.stringify(response) });
      return { type: "done", status: "finished" };
    } });
  await host.handle({ ...command, input });
  assert.equal(events.length, 1);
  assert.equal(events[0].agent, command.agent);
  assert.equal(events[0].type, "aiResult");
  return { ...events[0], calls };
}

test("Vorschläge verwenden übermittelte Entwürfe und keine Werkzeuge", async () => {
  for (const documents of [undefined, docs]) {
    const expected = { text: "", edits: documents ? edits : edits.slice(0, 1) };
    const { result, calls } = await submit({ ...input, documents }, expected);
    assert.deepEqual(result, expected);
    const [{ cmd, tools, decision }] = calls;
    assert.deepEqual(tools, {});
    assert.equal(decision.kind, "rejected");
    assert.ok(cmd.editor && cmd.readOnly && cmd.once && cmd.resumeId === null);
  }
});

test("Vor Modellaufruf Grenzen, Pfade, Version und Duplikate prüfen", async () => {
  const extra = { ...docs[1], text: "😀".repeat(60000) };
  for (const documents of [[], null, Array(9).fill(docs[0]), [docs[1]], [docs[0], docs[0]],
    [docs[0], extra], [{ ...docs[0], version: 2 }], [docs[0], { ...docs[1], version: -1 }],
    ...["../package.json", "C:/a", "/a", "foo\\bar", ".git/config", "host.mjs.", "missing"]
      .map(path => [docs[0], { ...docs[1], path }])]) {
    const { error, calls } = await submit({ ...input, documents }, {});
    assert.ok(error);
    assert.equal(calls.length, 0);
  }
  extra.text = "😀".repeat(59995) + "x";
  assert.ok((await submit({ ...input, documents: [docs[0], extra] }, { text: "", edits: [edits[0]] })).result);
});

test("Ungültige Teilantwort verwirft den gesamten Vorschlag", async () => {
  const first = edits[0];
  for (const answer of ["kein JSON", null, {}, { text: "", extra: true, edits },
    ...[[], [first, first], [first, { ...edits[1], before: "anders" }],
      [{ ...first, path: "models.mjs" }], [{ ...first, after: 12 }],
      [{ ...first, after: first.before }], [{ ...first, extra: true }]]
      .map(edits => ({ text: "", edits }))]) {
    assert.ok((await submit(input, answer)).error);
  }
});

test("Cursor erhält nur begrenzten Kontext und keine Berechtigungen", async () => {
  let options, prompt, disposed = 0;
  const sdk = { Agent: { create: async opts => {
    options = opts;
    return {
      async send(text) {
        prompt = JSON.parse(text.split("\n").at(-1));
        return { async *stream() {}, wait: async () => ({ status: "finished", result: '{"text":"x"}' }) };
      },
      [Symbol.asyncDispose]() { disposed++; },
    };
  } } };
  const events = [];
  await createRequests({ sdk, emit: e => events.push(e) }).start({ ...command,
    model: { id: "m", params: { shell: true, tools: "task" } },
    input: { ...input, kind: "complete", prefix: "a".repeat(5000), suffix: "b".repeat(2000), instruction: "secret" } });
  assert.deepEqual(events[0].result, { text: "x" });
  assert.equal(prompt.prefix.length, 4000);
  assert.equal(prompt.suffix.length, 1200);
  assert.equal(prompt.documents, undefined);
  assert.equal(prompt.instruction, "");
  assert.deepEqual(options.tools, []);
  assert.deepEqual(options.model.params, []);
  assert.deepEqual(options.local.customTools, {});
  assert.equal((await options.local.onToolApproval({ kind: "shell" })).kind, "rejected");
  assert.equal(disposed, 1);
});

test("Lokale Anfragen laufen unabhängig und werden bei Fensterende abgebrochen", async () => {
  const events = [], signals = new Map();
  const requests = createRequests({ emit: e => events.push(e), collect: async (_, req, signal) => {
    signals.set(req.query, signal);
    if (req.query !== "b") return new Promise(() => {});
    return { truncated: false, sources: [{ path: "host.mjs", text: "ok", startLine: 1,
      endLine: 1, score: 2, reason: "Treffer", kind: "file" }] };
  } });
  const start = agent => requests.start({ agent, cwd, input: { query: agent, maxChars: 20, maxFiles: 1 } });
  const pending = [start("a/1"), start("a/2")];
  await start("b");
  assert.equal(events[0].result.sources[0].text, "ok");
  requests.cancel("a/1");
  requests.close("a/");
  await Promise.all(pending);
  assert.equal(events.filter(e => e.error).length, 2);
  assert.ok(signals.get("a/1").aborted && signals.get("a/2").aborted);
  assert.equal(signals.get("b").aborted, false);
});

test("Timeout beendet hängende Modellanfrage genau einmal", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const events = [];
  const started = Promise.withResolvers();
  const requests = createRequests({ emit: e => events.push(e), runCodex: (_, emit, deny, signal) => {
    started.resolve(signal);
    return new Promise(() => {});
  } });
  const work = requests.start(command);
  const signal = await started.promise;
  t.mock.timers.tick(60000);
  await work;
  assert.ok(signal.aborted && events[0].error);
  assert.equal(events.length, 1);
});
