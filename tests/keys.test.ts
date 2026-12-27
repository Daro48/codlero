import assert from "node:assert/strict";
import { test } from "node:test";
import { type KeyPress, type Place, decideKey } from "../src/ui-keys.ts";

const press = (key: string, changes: Partial<KeyPress> = {}): KeyPress => ({
  key,
  shiftKey: false,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  repeat: false,
  isComposing: false,
  defaultPrevented: false,
  ...changes,
});
const places: Place[] = ["page", "composer", "clicked", "tabbed", "elsewhere"];

test("Enter sendet von der Seite, im Composer und auf angeklickten Knöpfen", () => {
  const sending = places.filter((place) => decideKey(press("Enter"), place, true) === "send");
  assert.deepEqual(sending, ["page", "composer", "clicked"]);
});

test("ohne Inhalt oder während eines Auftrags behält Enter seine Wirkung", () => {
  for (const place of places) assert.equal(decideKey(press("Enter"), place, false), null);
});

test("Enter mit Zusatztaste sendet nicht", () => {
  for (const key of ["shiftKey", "ctrlKey", "altKey", "metaKey"]) {
    assert.equal(decideKey(press("Enter", { [key]: true }), "page", true), null, key);
  }
});

test("greift bei Wiederholung, Zeicheneingabe und erledigten Tasten nie ein", () => {
  for (const key of ["repeat", "isComposing", "defaultPrevented"]) {
    assert.equal(decideKey(press("Enter", { [key]: true }), "page", true), null, key);
    assert.equal(decideKey(press("a", { [key]: true }), "page", true), null, key);
  }
});

test("Zeichen gehen nur von der Seite aus ins Nachrichtenfeld", () => {
  const typing = places.filter((place) => decideKey(press("a"), place, false) === "type");
  assert.deepEqual(typing, ["page"]);
  for (const key of ["ß", "7", "?", "€", "😀"]) assert.equal(decideKey(press(key), "page", true), "type", key);
  assert.equal(decideKey(press("A", { shiftKey: true }), "page", true), "type");
});

test("Leertaste, benannte Tasten und Tastenkürzel bleiben, wie sie sind", () => {
  for (const key of [" ", "Tab", "Escape", "ArrowDown", "PageUp", "F5", "Dead", "Process", "Backspace"]) {
    assert.equal(decideKey(press(key), "page", true), null, key);
  }
  for (const key of ["ctrlKey", "altKey", "metaKey"]) {
    assert.equal(decideKey(press("c", { [key]: true }), "page", true), null, key);
  }
});
