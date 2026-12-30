import assert from "node:assert/strict";
import { test } from "node:test";
import { dateLabel, isSecret, splitPath } from "../src/git-text.ts";

// Fest eingestellt, damit die Tests zur Zeitumstellung auf jedem Rechner dasselbe prüfen.
process.env.TZ = "Europe/Berlin";

test("trennt Ordner und Dateiname", () => {
  assert.deepEqual(splitPath("src/a/b.ts"), { folder: "src/a", name: "b.ts" });
  assert.deepEqual(splitPath("README.md"), { folder: "", name: "README.md" });
  assert.deepEqual(splitPath("Über uns/zwei Wörter.txt"), { folder: "Über uns", name: "zwei Wörter.txt" });
});

test("liefert auch für Ordner einen Namen", () => {
  assert.deepEqual(splitPath("src/neu/"), { folder: "src", name: "neu/" });
  assert.deepEqual(splitPath("neu/"), { folder: "", name: "neu/" });
  assert.deepEqual(splitPath("/"), { folder: "", name: "/" });
});

test("nennt heute und gestern beim Namen", () => {
  const today = new Date(2026, 4, 15, 12);
  assert.equal(dateLabel("2026-05-15", today), "heute");
  assert.equal(dateLabel("2026-05-14", today), "gestern");
  assert.equal(dateLabel("2026-05-13", today), "13.05.2026");
  assert.equal(dateLabel("2026-05-16", today), "16.05.2026");
  assert.equal(dateLabel("2025-05-15", today), "15.05.2025");
});

test("rechnet in lokaler Zeit", () => {
  // In UTC wäre es hier noch der Tag davor.
  assert.equal(dateLabel("2026-07-01", new Date(2026, 6, 1, 0, 30)), "heute");
  assert.equal(dateLabel("2026-06-30", new Date(2026, 6, 1, 0, 30)), "gestern");
});

test("beachtet Monats- und Jahreswechsel", () => {
  assert.equal(dateLabel("2025-12-31", new Date(2026, 0, 1, 8)), "gestern");
  assert.equal(dateLabel("2026-02-28", new Date(2026, 2, 1, 8)), "gestern");
  assert.equal(dateLabel("2028-02-29", new Date(2028, 2, 1, 8)), "gestern");
});

test("beachtet die Zeitumstellung", () => {
  // Der 29. März hat 23 Stunden, der 25. Oktober 25.
  assert.equal(dateLabel("2026-03-29", new Date(2026, 2, 30, 0, 30)), "gestern");
  assert.equal(dateLabel("2026-03-28", new Date(2026, 2, 30, 0, 30)), "28.03.2026");
  assert.equal(dateLabel("2026-10-24", new Date(2026, 9, 25, 23, 30)), "gestern");
});

test("lässt unlesbare Daten unverändert", () => {
  for (const date of ["", "gestern", "2026-5-1", "2026-02-30", "2026-13-01", "2026-05-15T10:00:00Z"]) {
    assert.equal(dateLabel(date, new Date(2026, 4, 15)), date);
  }
});

test("erkennt Dateien, die geheim sein könnten", () => {
  for (const path of [".env", "app/.env.local", ".ENV", "id_rsa", ".ssh/id_ed25519", "cert/server.pem", "a.key", "b.pfx"]) {
    assert.equal(isSecret(path), true, path);
  }
  for (const path of [".env.example", "app/.env.sample", "id_rsa.pub", "environment.ts", "src/keys.ts", "mein.env"]) {
    assert.equal(isSecret(path), false, path);
  }
});
