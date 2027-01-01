import assert from "node:assert/strict";
import { test } from "node:test";
import { chatLabel } from "../src/chat-groups.ts";
import { splitBlocks } from "../src/ui-code.ts";

const chat = { title: "Langer Chat ".repeat(9).trim(), projectName: "Projekt", id: "1", updatedAt: 0 };

test("Die vollständige Beschriftung nennt parallelen Chat, Arbeit, Projekt und Uhrzeit", () => {
  assert.equal(chatLabel(chat, "Arbeitet", true, "09:13"),
    `${chat.title}, Arbeitet, Projekt, Daneben geöffnet, 09:13`);
});

test("Fehlende Angaben hinterlassen keine Trennzeichen", () => {
  assert.equal(chatLabel({ ...chat, projectName: "" }, "", false, ""), chat.title);
});

test("Lange Codezeilen bleiben beim Streaming und nach Abschluss unverändert kopierbar", () => {
  const code = "  const path = '" + "verzeichnis/".repeat(150) + "';";
  for (const end of ["", "\n~~~"]) {
    assert.deepEqual(splitBlocks("~~~ts\n" + code + end), [{ kind: "code", language: "ts", text: code }]);
  }
});
