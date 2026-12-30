import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanTitle, filterChats, groupChats, timeLabel } from "../src/chat-groups.ts";
import type { ChatSummary } from "../src/types.ts";

const chat = (id: string, updatedAt = 0, title = id, projectName = ""): ChatSummary => ({
  id,
  title,
  projectName,
  updatedAt,
});
/** Ortszeit, der Monat zählt ab 1. */
const at = (year: number, month: number, day: number, hour = 12, minute = 0) =>
  new Date(year, month - 1, day, hour, minute).getTime();
const ids = (chats: ChatSummary[]) => chats.map(({ id }) => id);
const grouped = (chats: ChatSummary[], now: number) =>
  groupChats(chats, now).map((group) => [group.label, ...ids(group.chats)]);

test("die Suche findet Titel und Projektnamen ohne Groß- und Kleinschreibung", () => {
  const chats = [chat("a", 0, "Grüße ändern", "codlero"), chat("b", 0, "Login bauen", "Webshop")];
  assert.deepEqual(ids(filterChats(chats, "GRÜSSE")), []);
  assert.deepEqual(ids(filterChats(chats, "GRÜ")), ["a"]);
  assert.deepEqual(ids(filterChats(chats, "webSHOP")), ["b"]);
  assert.deepEqual(ids(filterChats(chats, "zzz")), []);
});

test("mehrere Wörter müssen alle vorkommen, auch über Titel und Projekt verteilt", () => {
  const chats = [chat("a", 0, "Login bauen", "Webshop"), chat("b", 0, "Login bauen", "codlero")];
  assert.deepEqual(ids(filterChats(chats, "  webshop   login ")), ["a"]);
});

test("eine leere Suche zeigt alles in der alten Reihenfolge", () => {
  const chats = [chat("b"), chat("a"), chat("c")];
  assert.deepEqual(ids(filterChats(chats, "")), ["b", "a", "c"]);
  assert.deepEqual(ids(filterChats(chats, "   ")), ["b", "a", "c"]);
});

test("Gruppen richten sich nach Kalendertagen und nicht nach 24 Stunden", () => {
  const now = at(2026, 12, 30, 0, 5);
  const chats = [
    chat("heute", at(2026, 12, 30, 0, 1)),
    chat("gestern spät", at(2026, 12, 29, 23, 59)),
    chat("gestern früh", at(2026, 12, 29, 0, 0)),
    chat("vorgestern", at(2026, 12, 28, 23, 59)),
    chat("vor sechs Tagen", at(2026, 12, 24, 0, 0)),
    chat("vor sieben Tagen", at(2026, 12, 23, 23, 59)),
  ];
  assert.deepEqual(grouped(chats, now), [
    ["Heute", "heute"],
    ["Gestern", "gestern spät", "gestern früh"],
    ["Letzte 7 Tage", "vorgestern", "vor sechs Tagen"],
    ["Älter", "vor sieben Tagen"],
  ]);
});

test("leere Gruppen fehlen, ohne Chats gibt es keine", () => {
  const now = at(2026, 12, 30);
  assert.deepEqual(grouped([chat("alt", at(2020, 1, 1)), chat("neu", now)], now), [
    ["Heute", "neu"],
    ["Älter", "alt"],
  ]);
  assert.deepEqual(groupChats([], now), []);
});

test("die Zeitumstellung verschiebt keinen Tag", () => {
  // In Deutschland hat der 29.03.2026 nur 23 und der 25.10.2026 ganze 25 Stunden.
  for (const [month, day] of [[3, 30], [10, 26]]) {
    const now = at(2026, month, day, 0, 30);
    assert.deepEqual(grouped([chat("a", at(2026, month, day - 1, 0, 10))], now), [["Gestern", "a"]]);
    assert.deepEqual(grouped([chat("a", at(2026, month, day - 2, 23, 50))], now), [["Letzte 7 Tage", "a"]]);
  }
});

test("Zeiten in der Zukunft zählen als heute", () => {
  const now = at(2026, 12, 30);
  assert.deepEqual(grouped([chat("a", at(2027, 1, 2))], now), [["Heute", "a"]]);
});

test("die Zeitangabe passt zur Gruppe", () => {
  const now = at(2026, 12, 30, 18);
  assert.equal(timeLabel(at(2026, 12, 30, 9, 5), now), "09:05");
  assert.equal(timeLabel(at(2026, 12, 29, 23, 59), now), "23:59");
  assert.equal(timeLabel(at(2026, 12, 28), now), "Mo");
  assert.equal(timeLabel(at(2026, 3, 4), now), "04.03.");
  assert.equal(timeLabel(at(2025, 3, 4), now), "04.03.25");
  assert.equal(timeLabel(0, now), "");
});

test("ein neuer Titel wird aufgeräumt, ein leerer ändert nichts", () => {
  assert.equal(cleanTitle("  Neuer \n Titel  ", "Alt"), "Neuer Titel");
  assert.equal(cleanTitle("   ", "Alt"), "Alt");
});
