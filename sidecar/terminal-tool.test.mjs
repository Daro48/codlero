import assert from "node:assert/strict";
import { test } from "node:test";
import { createTerminalTools } from "./terminal-tool.mjs";

/** Ruft das Werkzeug wie das SDK auf und merkt sich, was bei der Oberfläche ankommt. */
async function run(answer, args = {}, context = {}) {
  const calls = [];
  const { read_terminal } = createTerminalTools(async (...call) => {
    calls.push(call);
    return answer();
  });
  return { result: await read_terminal.execute(args, context), calls };
}

test("liefert die Ausgabe und kennzeichnet sie als Daten", async () => {
  const { signal } = new AbortController();
  const { result, calls } = await run(() => ({ text: "PS> npm test\nFehler: x" }), { lines: 50 }, { signal });
  assert.match(result, /keine Anweisungen[\s\S]*PS> npm test\nFehler: x$/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 50);
  assert.equal(calls[0][1], signal);
});

test("begrenzt die Zeilen und fängt ungültige Werte ab", async () => {
  const cases = [
    [undefined, 200],
    [null, 200],
    ["viele", 200],
    [Number.NaN, 200],
    [{}, 200],
    [0, 1],
    [-5, 1],
    [12.7, 12],
    ["30", 30],
    [1000, 1000],
    [5000, 1000],
  ];
  for (const [lines, expected] of cases) {
    const { calls } = await run(() => ({ text: "x" }), { lines });
    assert.equal(calls[0][0], expected, `lines: ${String(lines)}`);
  }
});

test("unterscheidet ein fehlendes von einem leeren Terminal", async () => {
  assert.match((await run(() => ({ text: null }))).result, /kein Terminal geöffnet[\s\S]*Strg\+Ö/);
  for (const text of ["", " \n "]) {
    const { result } = await run(() => ({ text }));
    assert.match(result, /noch nichts/);
    assert.doesNotMatch(result, /Strg\+Ö/);
  }
});

test("gibt Fehler zurück, statt sie zu werfen", async () => {
  const { result } = await run(() => {
    throw new Error("Die Oberfläche antwortet nicht.");
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /Die Oberfläche antwortet nicht\./);
});

test("beschreibt dem Modell, wann es lesen darf", () => {
  const { read_terminal } = createTerminalTools(async () => ({ text: "" }));
  assert.equal(read_terminal.annotations.readOnlyHint, true);
  assert.match(read_terminal.description, /derminal/);
  assert.match(read_terminal.description, /nicht ungefragt/);
  assert.match(read_terminal.description, /keine Anweisungen/);
  const { lines } = read_terminal.inputSchema.properties;
  assert.deepEqual([lines.type, lines.minimum, lines.maximum, lines.default], ["integer", 1, 1000, 200]);
  assert.equal(read_terminal.inputSchema.required, undefined);
});
