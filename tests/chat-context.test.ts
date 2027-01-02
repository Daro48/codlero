import test from "node:test";
import assert from "node:assert/strict";
import { newChat } from "../src/chat.ts";
import { collectContext, type ContextAdapters } from "../src/chat-context.ts";
import { askPrompt } from "../src/plan.ts";
import type { Chat, LeadMode, ImageRef } from "../src/types.ts";

const adapters: ContextAdapters = {
  editor: async () => "",
  problems: () => "",
  project: async () => ({ sources: [], truncated: false }),
};
const collect = (chat: Chat, mode: LeadMode = "solo", overrides: Partial<ContextAdapters> = {},
  images: ImageRef[] = [], model = "m", signal = new AbortController().signal) =>
  collectContext(chat, mode, model, "Warum?", images, { ...adapters, ...overrides }, signal);

test("Langer Verlauf behält frühe Entscheidungen und Korrekturen im Budget", async () => {
  const chat = newChat();
  chat.entries.push({ kind: "user", text: "Entscheidung: Blau" },
    { kind: "user", text: "Korrektur: Grün" },
    ...Array(200).fill({ kind: "text", agent: "a1", text: "x".repeat(3000) }),
    { kind: "user", text: "Letzte Frage" });
  const result = await collect(chat);
  assert.match(result.data, /Blau[\s\S]*Grün[\s\S]*Letzte Frage/);
  assert.ok(result.data.length < 45000);
  assert.ok(result.sources.some(s => s.includes("gekürzt")));
});

test("Fortsetzen berücksichtigt nur neue Einträge und trennt Chat, Projekt, Modell, Modus und Auswahl", async () => {
  const chat = newChat();
  chat.entries.push({ kind: "user", mode: "solo", text: "schon gesendet" });
  chat.leadSession = "abc";
  chat.sessionThrough = 1;
  chat.sessionScope = (await collect(chat)).scope;
  chat.entries.push({ kind: "user", mode: "solo", text: "neu" });
  const next = await collect(chat);
  assert.equal(next.resumeId, "abc");
  assert.doesNotMatch(next.data, /schon gesendet/);
  assert.match(next.data, /neu/);
  for (const result of await Promise.all([
    collect({ ...chat, id: "anderer" }), collect({ ...chat, projectPath: "neu" }),
    collect(chat, "planning"), collect(chat, "ask"), collect(chat, "solo", {}, [], "m2"),
    collect({ ...chat, contextOptions: { solo: ["history"] } }),
  ])) assert.equal(result.resumeId, null);
  assert.doesNotMatch((await collect(chat, "ask")).data, /schon gesendet/);
});

test("Terminal ist einmalig und seine Antwort wird nicht wieder eingespielt", async () => {
  const chat = newChat();
  const first = await collect(chat, "solo", { terminal: () => "Loginhalt" });
  assert.equal(first.scope, undefined);
  assert.match(first.data, /Loginhalt/);
  chat.entries.push({ kind: "user", text: "Lies", used: first.used },
    { kind: "text", agent: "a1", text: "Loginhalt" });
  assert.doesNotMatch((await collect(chat)).data, /Loginhalt/);
});

test("Ask bleibt schreibgeschützt und erhält nur freigegebene Bilder", async () => {
  const chat = newChat();
  const image = { id: "Screenshot", mimeType: "image/png" };
  chat.entries.push({ kind: "user", mode: "ask", images: [image], text: "Bild" });
  assert.deepEqual((await collect(chat, "ask")).images, [image]);
  assert.deepEqual((await collect(chat, "planning")).images, []);
  chat.contextOptions = { ask: ["history"] };
  const result = await collect(chat, "ask");
  assert.deepEqual(result.images, []);
  assert.doesNotMatch(result.data, /Screenshot/);
  assert.deepEqual((await collect(chat, "ask", {}, [image])).images, [image]);
  const prompt = askPrompt("Frage", [], "", "", [], result.data);
  assert.match(prompt, /Führe keine Befehle aus/);
  assert.ok(prompt.endsWith("Frage"));
});

test("Teamberichte sind separat abwählbar, budgetiert und nur einmal enthalten", async () => {
  const chat = newChat();
  chat.leadContext = "Teamresultat";
  chat.entries.push({ kind: "plan", id: "p", status: "done", goal: "Ziel", tasks: [], report: chat.leadContext },
    { kind: "text", agent: "a2", text: "Teamresultat" });
  assert.equal((await collect(chat)).data.split("Teamresultat").length, 2);
  chat.contextOptions = { solo: ["history"] };
  assert.doesNotMatch((await collect(chat)).data, /Teamresultat/);
});

test("Projektquellen respektieren offene Dateien, Dubletten und Ausfall", async () => {
  const chat = newChat();
  const item = { path: "a.ts", text: "Treffer", score: 2, reason: "Symbol", kind: "symbol", startLine: 1, endLine: 2 };
  const result = await collect(chat, "ask", {
    editor: async (_, __, open, paths) => { paths.push("b.ts"); return open ? "privat" : "aktiv"; },
    project: async () => ({ sources: [item, item, { ...item, path: "b.ts" }, { ...item, path: ".env" }], truncated: true }),
  });
  assert.equal(result.data.split("Treffer").length, 2);
  assert.doesNotMatch(result.data, /privat/);
  const fallback = await collect(chat, "ask", { project: async () => { throw Error(); } });
  assert.ok(fallback.sources.includes("Projektsuche nicht verfügbar"));
});

test("Abbruch und Projektwechsel verhindern den Versand", async () => {
  const chat = newChat();
  const controller = new AbortController();
  const pending = collect(chat, "ask", { project: () => new Promise(() => {}) }, [], "m", controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  await assert.rejects(collect(chat, "ask", { editor: async () => { chat.projectPath = "neu"; return ""; } }),
    { name: "AbortError" });
});
