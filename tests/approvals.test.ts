import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type ApprovalRequest,
  announcement,
  changeLabel,
  chatOf,
  countChanges,
  describeRequest,
  diffLines,
  fileOf,
  isRisky,
  rejection,
  reveal,
} from "../src/approvals-text.ts";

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

test("zählt nur hinzugefügte und entfernte Zeilen", () => {
  assert.deepEqual(countChanges(diffLines("- eins\nzwei\n\ndrei\n", true)), { added: 4, removed: 0 });
  assert.deepEqual(countChanges(diffLines("  a\n- b\n+ c\n+ d\n...\n@@ -1 +1 @@\n  - e\n  + f", false)), {
    added: 2,
    removed: 1,
  });
  assert.deepEqual(countChanges(diffLines("  a\n...\n  b\n", false)), { added: 0, removed: 0 });
  assert.deepEqual(countChanges([]), { added: 0, removed: 0 });
});

test("nennt den Umfang in Worten und bei Gekürztem nur als Mindestwert", () => {
  assert.equal(changeLabel({ added: 12, removed: 1 }, false), "12 Zeilen hinzugefügt, 1 Zeile entfernt");
  assert.equal(
    changeLabel({ added: 1, removed: 0 }, true),
    "mindestens 1 Zeile hinzugefügt, mindestens 0 Zeilen entfernt",
  );
});

test("schickt beim Ablehnen nur einen Grund mit, wenn einer dasteht", () => {
  assert.deepEqual(rejection("  Nimm pnpm. "), { decision: "reject", reason: "Nimm pnpm." });
  assert.deepEqual(rejection(""), { decision: "reject" });
  assert.deepEqual(rejection(" \t"), { decision: "reject" });
});

test("stuft Löschen, Unbekanntes und Unvollständiges als riskant ein", () => {
  const risky: ApprovalRequest[] = [{ kind: "delete", path: "a.txt" }, { kind: "neu" }, { kind: "write", path: "a.txt" }];
  for (const request of risky) assert.equal(isRisky(request), true, request.kind);
  const usual: ApprovalRequest[] = [
    { kind: "shell", command: "npm test" },
    { kind: "write", path: "a.txt", diff: "" },
    { kind: "read", path: "a.txt" },
    { kind: "mcp", toolName: "merge" },
  ];
  for (const request of usual) assert.equal(isRisky(request), false, request.kind);
});

test("trennt den Dateinamen vom Ordner, ohne etwas wegzulassen", () => {
  const parts = (path: string) => fileOf({ kind: "delete", path });
  assert.deepEqual(parts("C:\\projekt/src\\a.ts"), { folder: "C:\\projekt/src\\", name: "a.ts" });
  assert.deepEqual(parts("a.ts"), { folder: "", name: "a.ts" });
  assert.deepEqual(parts("src/ordner/"), { folder: "src/", name: "ordner/" });
  assert.deepEqual(parts("/"), { folder: "", name: "/" });
  // Der Backslash der sichtbar gemachten Zeichen ist keine Ordnergrenze.
  assert.deepEqual(parts("src/a\u202etxt.exe"), { folder: "src/", name: "a\\u202etxt.exe" });
  assert.deepEqual(parts("s\u200brc/a\nb"), { folder: "s\\u200brc/", name: "a\nb" });
  assert.equal(fileOf({ kind: "shell", command: "x", path: "a.ts" }), null);
  assert.equal(fileOf({ kind: "read", path: 5 }), null);
});

test("sagt neue Anfragen kurz an", () => {
  const description = describeRequest({ kind: "shell", command: "npm test\nnpm run build", workingDirectory: "C:\\" });
  assert.equal(announcement("Agent 2", description, 1), "Erlaubnis nötig. Agent 2: Befehl ausführen: npm test");
  assert.equal(announcement("", description, 3), "3 Anfragen warten. Neu: Befehl ausführen: npm test");
});
