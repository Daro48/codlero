import assert from "node:assert/strict";
import { test } from "node:test";
import { counterText, findMatches, matchFrom, movePosition, stepMatch } from "../src/files-search.ts";

test("sucht wörtlich und liefert UTF-16-Positionen im Original", () => {
  assert.deepEqual(findMatches("İ😀Ä.*ä.*", "ä.*", 2), {
    matches: [{ start: 3, end: 6 }, { start: 6, end: 9 }],
    more: false,
  });
  assert.deepEqual(findMatches("𐐀", "𐐨", 1).matches, [{ start: 0, end: 2 }]);
  assert.deepEqual(findMatches("abc", "", 1), { matches: [], more: false });
});

test("begrenzt Treffer und zeigt den passenden Zähler", () => {
  const { matches, more } = findMatches("a".repeat(1024 ** 2), "A", 1000);
  assert.equal(matches.length, 1000);
  assert.equal(counterText("A", 1, matches.length, more), "2 von 1000+");
  assert.equal(counterText("x", -1, 0, false), "Keine Treffer");
  assert.equal(counterText("", -1, 0, false), "");
});

test("navigiert in beide Richtungen und bleibt beim Aktualisieren am letzten Treffer", () => {
  const { matches } = findMatches("ab ab", "a", 5);
  assert.equal(matchFrom([], 0, true), -1);
  assert.equal(matchFrom(matches, 3, true), 1);
  assert.equal(matchFrom(matches, 4, true), 0);
  assert.equal(matchFrom(matches, 4, false), 1);
  assert.equal(stepMatch(1, 2, 1), 0);
  assert.equal(stepMatch(0, 2, -1), 1);
});

test("verschiebt Positionen bei Einfügungen und Löschungen vor dem Treffer", () => {
  assert.equal(movePosition("abc", "xabc", 0), 1);
  assert.equal(movePosition("abc", "abXc", 2, true), 2);
  assert.equal(movePosition("abc", "abXc", 2), 3);
  assert.equal(movePosition("abc", "abcx", 1), 1);
  assert.equal(movePosition("xyzabc", "abc", 4), 1);
  assert.equal(movePosition("abcdef", "abXef", 3), 2);
});
