import assert from "node:assert/strict";
import { test } from "node:test";
import { type ApprovalRequest, announcement, chatOf, describeRequest, diffLines, reveal } from "../src/approvals-text.ts";

const titleOf = (request: ApprovalRequest) => describeRequest(request).title;

test("findet den Chat im Namen des Agenten", () => {
  assert.equal(chatOf("abc:lead"), "abc");
  assert.equal(chatOf("abc:plan:a2"), "abc");
});

test("zeigt den ganzen Befehl und den Ordner", () => {
  const command = `npm test\n${"x".repeat(5000)}`;
  const { title, details } = describeRequest({ kind: "shell", command, workingDirectory: "C:\\projekt" });
  assert.equal(title, "Befehl ausführen");
  assert.deepEqual(details, [
    { type: "code", label: "Befehl", text: command },
    { type: "line", label: "Ordner", text: "C:\\projekt" },
  ]);
});

test("unterscheidet neue und geänderte Dateien", () => {
  const added = describeRequest({ kind: "write", path: "a.txt", isNewFile: true, diff: "- eins\nzwei\n" });
  assert.equal(added.title, "Datei anlegen");
  assert.deepEqual(added.details[1], {
    type: "diff",
    label: "Inhalt",
    lines: [
      { kind: "added", text: "+ - eins" },
      { kind: "added", text: "+ zwei" },
    ],
  });
  assert.equal(titleOf({ kind: "write", path: "a.txt", isNewFile: false, diff: "- a\n+ b" }), "Datei ändern");

  const empty = describeRequest({ kind: "write", path: "a.txt", isNewFile: true, diff: "" });
  assert.deepEqual(empty.details[1], { type: "line", label: "Inhalt", text: "Die Datei ist leer." });
});

test("erkennt neue, entfernte und ausgelassene Zeilen", () => {
  assert.deepEqual(
    diffLines("  a\r\n- b\r\n+ c\r\n...\r\n@@ -1 +1 @@\n", false).map(({ kind }) => kind),
    ["same", "removed", "added", "gap", "gap", "same"],
  );
});

test("beschreibt Löschen, Lesen und Werkzeuge", () => {
  assert.equal(titleOf({ kind: "delete", path: "a.txt" }), "Datei löschen");
  assert.equal(titleOf({ kind: "read", path: "C:\\geheim.txt" }), "Außerhalb des Projekts lesen");
  const tool = describeRequest({ kind: "mcp", serverName: "github", toolName: "merge", args: { id: 1 } });
  assert.deepEqual(
    tool.details.map(({ label }) => label),
    ["Werkzeug", "MCP-Server", "Argumente"],
  );
  assert.deepEqual(tool.details[2], { type: "code", label: "Argumente", text: '{\n  "id": 1\n}' });
});

test("zeigt Unbekanntes und Unvollständiges als JSON statt es zu verschweigen", () => {
  const requests: ApprovalRequest[] = [
    { kind: "neu", ziel: "x" },
    { kind: "shell", command: " " },
    { kind: "write", path: "a.txt" },
    { kind: "delete" },
    { kind: "read", path: 5 },
    { kind: "mcp", serverName: "github" },
  ];
  for (const request of requests) {
    const { title, details } = describeRequest(request);
    assert.equal(title, "Unbekannter Vorgang");
    assert.deepEqual(details, [{ type: "code", label: "Anfrage", text: JSON.stringify(request, null, 2) }]);
  }
});

test("nennt Grund und Kürzung nur, wenn es sie gibt", () => {
  const plain = describeRequest({ kind: "delete", path: "a.txt", reason: 7, truncated: "ja" });
  assert.deepEqual([plain.reason, plain.truncated], ["", false]);
  const full = describeRequest({ kind: "delete", path: "a.txt", reason: "Aufräumen", truncated: true });
  assert.deepEqual([full.reason, full.truncated], ["Aufräumen", true]);
});

test("macht versteckte Zeichen sichtbar und lässt normale in Ruhe", () => {
  assert.equal(reveal("echo a\u202eb\u200b\rc"), "echo a\\u202eb\\u200b\\u000dc");
  assert.equal(reveal("Grüße\t👩‍💻\r\nzweite Zeile"), "Grüße\t👩‍💻\nzweite Zeile");
});

test("sagt neue Anfragen kurz an", () => {
  const description = describeRequest({ kind: "shell", command: "npm test\nnpm run build", workingDirectory: "C:\\" });
  assert.equal(announcement("Agent 2", description, 1), "Erlaubnis nötig. Agent 2: Befehl ausführen: npm test");
  assert.equal(announcement("", description, 3), "3 Anfragen warten. Neu: Befehl ausführen: npm test");
});
