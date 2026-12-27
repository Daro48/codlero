// @ts-check
// Wird vom Rust-Backend gestartet. Befehle kommen als JSON-Zeilen über stdin,
// Ereignisse gehen als JSON-Zeilen über stdout zurück.
import { createInterface } from "node:readline";
import { createHost } from "./host.mjs";

// stdout gehört allein dem Protokoll, alles andere geht nach stderr.
console.log = console.info = console.debug = (...args) => console.error(...args);

/** @param {Record<string, unknown>} event */
const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);

const sdk = await import("@cursor/sdk");
const host = createHost({ sdk, emit });

const lines = createInterface({ input: process.stdin });

lines.on("line", (line) => {
  if (!line.trim()) return;
  Promise.resolve()
    .then(() => host.handle(JSON.parse(line)))
    .catch((err) => console.error("Befehl fehlgeschlagen:", err instanceof Error ? err.message : err));
});

// Endet die App, schließt sich stdin. Dann dürfen keine Agenten weiterlaufen.
// Node beendet sich danach von selbst, der Timer greift nur, falls etwas hängen bleibt.
lines.on("close", async () => {
  setTimeout(() => process.exit(1), 5000).unref();
  await host.closeAll();
});
