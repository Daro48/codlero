import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";

const source = await readFile(new URL("../src/ai-bridge.ts", import.meta.url), "utf8");
const js = stripTypeScriptTypes(source)
  .replace(/^import .* from "@tauri-apps\/api\/.*";/gm, "")
  .replaceAll("export function", "function");
const inject = new Function("invoke", "listen", js + "\nreturn {requestEditorAI, requestProjectContext}");

function setup() {
  const calls = [], listeners = new Set();
  const api = inject(async (name, args) => { calls.push({ name, args }); },
    async (name, fn) => {
      assert.equal(name, "agent-event");
      listeners.add(fn);
      return () => listeners.delete(fn);
    });
  const emit = payload => listeners.forEach(fn => fn({ payload }));
  return { ...api, calls, listeners, emit };
}

const tick = () => new Promise(resolve => setImmediate(resolve));
const model = { id: "m", params: [] };
const context = { query: "q", maxChars: 20, maxFiles: 1 };

test("Antworten landen auch in umgekehrter Reihenfolge beim richtigen Aufrufer", async () => {
  const api = setup();
  const signal = new AbortController().signal;
  const input = { kind: "edit", documents: [{ path: "a", text: "a", version: 1 }] };
  const editor = api.requestEditorAI("root", model, input, signal);
  const local = api.requestProjectContext("root", context, signal);
  await tick();
  const [a, b] = api.calls;
  assert.equal(a.name, "ai_request");
  assert.match(a.args.id, /^[0-9a-f]{32}$/);
  assert.deepEqual(a.args.input, input);
  assert.equal(b.args.model, null);
  assert.notEqual(a.args.id, b.args.id);
  api.emit({ type: "aiResult", agent: "ai-other", error: "fremd" });
  api.emit({ type: "aiResult", agent: "ai-" + b.args.id, result: { sources: [], truncated: false } });
  assert.equal((await local).truncated, false);
  assert.equal(api.listeners.size, 1);
  api.emit({ type: "aiResult", agent: "ai-" + a.args.id, result: { text: "ok" } });
  assert.deepEqual(await editor, { text: "ok" });
  assert.equal(api.listeners.size, 0);
});

test("Abbruch vor und nach Versand entfernt Listener und begrenzt Kontext", async () => {
  const api = setup();
  const controller = new AbortController();
  const work = api.requestEditorAI("root", model, { kind: "complete", prefix: "x".repeat(9000),
    suffix: "y".repeat(8000), documents: [{}], selection: "secret" }, controller.signal);
  await tick();
  const { input, id } = api.calls[0].args;
  assert.equal(input.prefix.length, 4000);
  assert.equal(input.suffix.length, 1200);
  assert.ok(!input.documents && !input.selection);
  controller.abort();
  await assert.rejects(work, { name: "AbortError" });
  await assert.rejects(api.requestProjectContext("root", context, controller.signal));
  assert.deepEqual(api.calls[1], { name: "cancel_agent", args: { agent: "ai-" + id } });
  assert.equal(api.calls.length, 2);
  assert.equal(api.listeners.size, 0);
});

test("Timeout und Prozessende räumen ausstehende Anfragen auf", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const timeout of [false, true]) {
    const api = setup();
    const work = api.requestProjectContext("root", context, new AbortController().signal);
    await tick();
    if (timeout) t.mock.timers.tick(16000);
    else api.emit({ type: "exited" });
    await assert.rejects(work, timeout ? /Zeitlimit/ : /Hilfsprozess/);
    assert.equal(api.listeners.size, 0);
    assert.equal(api.calls.length, timeout ? 2 : 1);
  }
});
