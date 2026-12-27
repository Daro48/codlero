// @ts-check
// Beantwortet eine einzelne Anfrage: Schlüssel prüfen ("me") oder Modelle auflisten ("models").
// Der Schlüssel kommt über stdin, damit er in keiner Prozessliste auftaucht.
import { text } from "node:stream/consumers";
import { describeError } from "./errors.mjs";
import { toModel } from "./models.mjs";

console.log = console.info = console.debug = (...args) => console.error(...args);

const { op, apiKey } = JSON.parse(await text(process.stdin));
const sdk = await import("@cursor/sdk");

/** @type {Record<string, unknown>} */
let answer;
try {
  if (op === "models") {
    answer = { ok: true, models: (await sdk.Cursor.models.list({ apiKey })).map(toModel) };
  } else {
    const user = await sdk.Cursor.me({ apiKey });
    answer = { ok: true, account: user.userEmail ?? user.apiKeyName };
  }
} catch (err) {
  answer = { ok: false, ...describeError(sdk, err) };
}
// Kein process.exit(): Unter Windows stürzt Node ab, solange noch Verbindungen offen sind.
process.stdout.write(`${JSON.stringify(answer)}\n`);
