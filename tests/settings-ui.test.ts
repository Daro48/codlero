import test from "node:test";
import assert from "node:assert/strict";
import { cursorStatus, codexResult, projectInfo } from "../src/settings-ui.ts";

test("Der Windows-Speicher belegt keine Cursor-Anmeldung", () => {
  assert.deepEqual(cursorStatus(true), ["stored", "Schlüssel gespeichert."]);
  assert.deepEqual(cursorStatus(false), ["empty", "Kein Schlüssel gespeichert."]);
});

test("Nur erfolgreiche Codex-Ereignisse bestätigen den Anmeldestatus", () => {
  assert.deepEqual(codexResult(true, true, ""), ["signed-in", "Angemeldet."]);
  assert.deepEqual(codexResult(false, true, ""), ["signed-out", "Abgemeldet."]);
  for (const login of [true, false]) {
    assert.deepEqual(codexResult(login, false, "Codex fehlt."), ["error", "Codex fehlt."]);
  }
});

test("Projekt zeigt Ordnernamen, vollständigen Pfad und Wechselsperre", () => {
  const button = { dataset: {}, title: "", setAttribute() {} };
  const label = { textContent: "" };
  const path = "C:/Test/" + "a".repeat(180) + "/Projekt";
  projectInfo(button, label, "", path, true);
  assert.equal(label.textContent, "Projekt");
  assert.ok(button.title.startsWith(path));
  assert.match(button.title, /kein Wechsel/);
  projectInfo(button, label, "", "", false);
  assert.equal(label.textContent, "Projektordner wählen");
});
