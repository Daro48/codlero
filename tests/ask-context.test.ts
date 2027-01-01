import { test } from "node:test";
import assert from "node:assert/strict";
import { askEditor, askImages } from "../src/ask-context.ts";
import { askPrompt } from "../src/plan.ts";
import type { Entry } from "../src/types.ts";

test("Ask erhält ältere Beiträge, Hinweise, Werkzeuge, Pläne und den Teambericht", () => {
  const history: Entry[] = [
    { kind: "user", text: "Meine erste Frage" },
    { kind: "text", agent: "a3", text: "Siehe src/login.ts" },
    { kind: "tools", agent: "a3", calls: [{ name: "lesen", status: "failed", callId: "1" }] },
    { kind: "note", error: true, text: "Zugriff verweigert" },
    { kind: "plan", id: "p", goal: "Anmeldung", status: "open",
      tasks: [{ agent: "a2", title: "Test", instructions: "Grenzfälle prüfen" }] },
    ...Array(25).fill({ kind: "text", agent: "a1", text: "x".repeat(900) }),
  ];
  const result = askPrompt("Warum?", history, "Ergebnis der Teamrunde");
  for (const value of ["Meine erste Frage", "a3", "src/login.ts", "lesen", "failed", "Zugriff verweigert",
    "open", "Grenzfälle prüfen", "Ergebnis der Teamrunde"]) assert.ok(result.includes(value), value);
  assert.ok(result.endsWith("Warum?"));
});

test("Lange Chats kennzeichnen Auszüge und behalten frühe Treffer und letzte Antworten", () => {
  const prompt = askPrompt("Was war mit Timeout42?", [
    { kind: "text", agent: "a1", text: "x".repeat(50000) + "Timeout42 in server.ts" + "y".repeat(50000) },
    { kind: "text", agent: "a4", text: "älteres Agentenergebnis" },
    ...Array(80).fill({ kind: "text", agent: "a1", text: "z".repeat(5000) }),
    { kind: "user", text: "Letzte Rückfrage" },
  ]);
  assert.match(prompt, /Auszüge.*\n.*server\.ts[\s\S]*älteres Agentenergebnis[\s\S]*Letzte Rückfrage/);
  assert.ok(prompt.length < 185000);
});

test("Editor liest Auswahl, Cursor und offene Puffer ausschließlich aus dem Projekt", async () => {
  const file = (fsPath: string, value: string) => ({
    uri: { scheme: "file", fsPath }, getValue: () => value,
    getOffsetAt: () => 1, getValueInRange: () => "Auswahl",
  });
  const active = file("c:/app/src/main.ts", "ungespeichert");
  const other = file("C:/app-alt/main.ts", "fremd");
  const view = { getModel: () => active, getPosition: () => ({ lineNumber: 8, column: 2 }),
    getSelection: () => ({ isEmpty: () => false }) };
  const runtime = async () => ({ editor: { getModels: () => [active, other,
    file("C:/app/lib.ts", "Entwurf"), file("C:/app/../lib.ts", "fremd"), file("C:/app/secret.ts", "privat")] } });
  const result = await askEditor("C:\\App", "lib.ts und main.ts", view as never, runtime as never);
  assert.match(result, /src\/main.ts.*lineNumber":8.*column":2.*Auswahl.*ungespeichert[\s\S]*Entwurf/);
  assert.doesNotMatch(result, /fremd|privat/);
  assert.equal(await askEditor("C:/else", "main.ts", view as never, runtime as never), "");
  assert.equal(await askEditor("C:/App", "", null), "");
});

test("Neue Anhänge haben Vorrang, ältere Bilder werden dedupliziert", () => {
  const image = { id: "alt", mimeType: "image/png" };
  const history: Entry[] = Array(3).fill({ kind: "user", text: "", images: [image] });
  assert.deepEqual(askImages(history, []), [image]);
  const current = [{ ...image, id: "neu" }];
  assert.deepEqual(askImages(history, current), current);
});
