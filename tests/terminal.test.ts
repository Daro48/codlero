import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_TEXT, type Rows, countLines, lastLines, previewText, withoutLastBreak } from "../src/terminal-text.ts";

/** Nachbau des Puffers. Ein `>` am Anfang heißt, die Zeile setzt die vorige fort. */
function rows(...lines: string[]): Rows {
  return {
    length: lines.length,
    getLine: (y) => ({
      isWrapped: lines[y].startsWith(">"),
      translateToString: () => lines[y].replace(/^>/, ""),
    }),
  };
}

test("liest die letzten Zeilen ohne leeren Rest", () => {
  const buffer = rows("eins", "zwei  ", "", "drei", "", "   ", "");
  assert.equal(lastLines(buffer, 100), "eins\nzwei\n\ndrei");
  assert.equal(lastLines(buffer, 1), "drei");
  assert.equal(lastLines(buffer, 3), "zwei\n\ndrei");
});

test("ein leeres Terminal ergibt leeren Text", () => {
  assert.equal(lastLines(rows(), 10), "");
  assert.equal(lastLines(rows("", " ", ""), 10), "");
});

test("setzt umbrochene Zeilen zusammen und zählt sie als eine", () => {
  const buffer = rows("davor", "Fehler in ", ">Datei C:\\Uhr\\", ">main.ts  ", "PS>");
  assert.equal(lastLines(buffer, 2), "Fehler in Datei C:\\Uhr\\main.ts\nPS>");
  assert.equal(lastLines(buffer, 3), "davor\nFehler in Datei C:\\Uhr\\main.ts\nPS>");
});

test("behält eine Fortsetzung, deren Anfang schon aus dem Verlauf gefallen ist", () => {
  assert.equal(lastLines(rows(">Rest", ">davon", "PS>"), 10), "Restdavon\nPS>");
});

test("kürzt zu langen Text am Anfang", () => {
  const fits = "x".repeat(MAX_TEXT);
  assert.equal(lastLines(rows(fits), 10), fits);

  const long = lastLines(rows("Anfang", fits, "Ende"), 10);
  assert.equal(long.length, MAX_TEXT);
  assert.match(long, /^\[Der Anfang fehlt[^\n]*\]\nx/);
  assert.ok(long.endsWith("x\nEnde"));
});

test("halbiert beim Kürzen kein Emoji", () => {
  for (const end of ["", "x"]) {
    const text = lastLines(rows("🙂".repeat(MAX_TEXT) + end), 1);
    assert.ok(text.length <= MAX_TEXT);
    assert.ok(text.isWellFormed());
  }
});

test("entfernt genau einen abschließenden Umbruch vor dem Einfügen", () => {
  for (const end of ["\r\n", "\r", "\n"]) {
    assert.equal(withoutLastBreak(end), "");
    assert.equal(withoutLastBreak("ls" + end), "ls");
    assert.equal(withoutLastBreak("ls" + end + end), "ls" + end);
    assert.equal(countLines(withoutLastBreak("ls" + end + end)), 2);
  }
  assert.equal(countLines("a\rb\nc\r\nd"), 4);
});

test("die Vorschau begrenzt Zeilen und Zeichen und macht Steuerzeichen sichtbar", () => {
  const long = "😀".repeat(120);
  assert.equal(previewText(long + "x\r\n\x1b[31m\r3\n4\n5\n6"), long + " …\n␛[31m\n3\n4\n5\n…");
});
