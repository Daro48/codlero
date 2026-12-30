import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { countLabel, findMatches, matchAt, nearestMatch, stepMatch } from "../src/terminal-search.ts";

const { Terminal } = createRequire(import.meta.url)("@xterm/xterm");

async function search(text: string, query: string, cols = 5) {
  const term = new Terminal({ cols, rows: 2 });
  try {
    await new Promise<void>((done) => term.write(text, done));
    return findMatches(term.buffer.active, query, cols);
  } finally {
    term.dispose();
  }
}

test("sucht im Verlauf über mehrere Umbrüche, aber nicht über echte Zeilenenden", async () => {
  const text = "abcD efghijk\r\nmehr\r\nEnde";
  assert.deepEqual(await search(text, "d EFGHIJK"), [{ row: 0, column: 3, length: 9 }]);
  assert.deepEqual(await search(text, "kmehr"), []);
  assert.deepEqual(await search(text, ""), []);
});

test("zählt die freie Randzelle vor einem breiten Zeichen nur für die Auswahl", async () => {
  const text = "abcd界😀e\u0301X";
  assert.deepEqual(await search(text, "d界"), [{ row: 0, column: 3, length: 4 }]);
  assert.deepEqual(await search(text, "😀É"), [{ row: 1, column: 2, length: 2 }]);
  assert.deepEqual(await search(text, "x"), [{ row: 1, column: 4, length: 1 }]);
});

test("findet den markierten Treffer nach neuer Ausgabe und springt in beide Richtungen", async () => {
  const matches = await search("abAB\r\nAB", "ab");
  assert.equal(matches.length, 3);
  assert.equal(nearestMatch(matches, { row: 0, column: 1 }), 1);
  assert.equal(nearestMatch(matches, { row: 2, column: 0 }), 2);
  assert.equal(matchAt(matches, { row: 0, column: 2 }), 1);
  assert.equal(matchAt(matches, { row: 0, column: 1 }), -1);
  assert.equal(stepMatch(3, 0, -1), 2);
  assert.equal(stepMatch(3, 2, 1), 0);
  assert.equal(stepMatch(0, -1, 1), -1);
  assert.equal(countLabel(0, -1), "Keine Treffer");
  assert.equal(countLabel(3, 1), "2 von 3");
});
