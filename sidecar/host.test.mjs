import assert from "node:assert/strict";
import { test } from "node:test";
import { createHost } from "./host.mjs";
import { toModel } from "./models.mjs";

class AuthenticationError extends Error {}
class RateLimitError extends Error {}
class NetworkError extends Error {}
class ConfigurationError extends Error {}
class AgentNotFoundError extends Error {}

/** Nachbau des SDK, damit die Tests weder Schlüssel noch Guthaben brauchen. */
function fakeSdk({ onSend, onCreate, onResume } = {}) {
  const log = { created: [], resumed: [], disposed: 0 };
  const handle = (agentId) => ({
    agentId,
    send: (text, options) => onSend(text, options),
    async [Symbol.asyncDispose]() {
      log.disposed += 1;
    },
  });
  const sdk = {
    AuthenticationError,
    RateLimitError,
    NetworkError,
    ConfigurationError,
    AgentNotFoundError,
    Agent: {
      async create(options) {
        await onCreate?.(options);
        log.created.push(options);
        return handle(`agent-${log.created.length}`);
      },
      async resume(id, options) {
        await onResume?.(id);
        log.resumed.push({ id, options });
        return handle(id);
      },
    },
  };
  return { sdk, log };
}

function simpleRun({ events = [], result }) {
  return {
    async *stream() {
      yield* events;
    },
    wait: async () => result,
    cancel: async () => {},
  };
}

/** Läuft, bis er abgebrochen wird. */
function endlessRun() {
  let stop;
  const stopped = new Promise((resolve) => (stop = resolve));
  return {
    async *stream() {
      await stopped;
    },
    wait: async () => ({ status: "cancelled" }),
    cancel: async () => stop(),
  };
}

const finished = async () => simpleRun({ result: { status: "finished" } });

const command = (extra = {}) => ({
  type: "send",
  agent: "chat:lead",
  cwd: "C:/projekt",
  apiKey: "key-1",
  model: { id: "composer-2.5", params: [] },
  text: "Hallo",
  ...extra,
});

function setup(options) {
  const events = [];
  const { sdk, log } = fakeSdk(options);
  return { host: createHost({ sdk, emit: (event) => events.push(event) }), events, log };
}

const nextTick = () => new Promise((resolve) => setImmediate(resolve));

test("streamt Text und Werkzeuge und meldet das Ende", async () => {
  const { host, events } = setup({
    onSend: async (_text, { onDelta }) => {
      onDelta({ update: { type: "text-delta", text: "Hal" } });
      onDelta({ update: { type: "text-delta", text: "lo" } });
      return simpleRun({
        events: [{ type: "tool_call", call_id: "1", name: "read", status: "running" }],
        result: { status: "finished", result: "Hallo", usage: { totalTokens: 42 } },
      });
    },
  });
  await host.handle(command());

  assert.deepEqual(
    events.map((e) => e.type),
    ["started", "text", "text", "session", "tool", "done"],
  );
  assert.equal(events.find((e) => e.type === "session").sessionId, "agent-1");
  assert.equal(events.at(-1).status, "finished");
  assert.equal(events.at(-1).tokens, 42);
});

test("zeigt das Endergebnis, wenn kein Text gestreamt wurde", async () => {
  const { host, events } = setup({
    onSend: async () => simpleRun({ result: { status: "finished", result: "Fertig" } }),
  });
  await host.handle(command());
  assert.equal(events.find((e) => e.type === "text").text, "Fertig");
});

test("schickt Bilder mit und ohne Bilder nur den Text", async () => {
  const sent = [];
  const { host } = setup({
    onSend: (message) => {
      sent.push(message);
      return finished();
    },
  });
  const images = [{ data: "iVBORw0KGgo=", mimeType: "image/png" }];
  await host.handle(command({ images }));
  await host.handle(command({ images: [] }));
  await host.handle(command());
  assert.deepEqual(sent, [{ text: "Hallo", images }, "Hallo", "Hallo"]);
});

test("behält den Agenten für Folgefragen", async () => {
  const { host, log } = setup({ onSend: finished });
  await host.handle(command());
  await host.handle(command({ text: "Weiter" }));
  assert.equal(log.created.length, 1);
  assert.equal(log.resumed.length, 0);
});

test("setzt die Unterhaltung mit anderem Modell und nur mit Leserechten fort", async () => {
  const { host, log } = setup({ onSend: finished });
  await host.handle(command());
  await host.handle(command({ model: { id: "claude" }, readOnly: true }));

  assert.equal(log.created.length, 1);
  assert.equal(log.disposed, 1);
  assert.equal(log.resumed[0].id, "agent-1");
  assert.equal(log.resumed[0].options.model.id, "claude");
  assert.deepEqual(log.resumed[0].options.tools, ["read", "grep", "glob", "ls"]);
});

test("setzt nach einem Neustart fort oder beginnt neu, wenn nichts da ist", async () => {
  const known = setup({ onSend: finished });
  await known.host.handle(command({ resumeId: "agent-alt" }));
  assert.equal(known.log.resumed[0].id, "agent-alt");
  assert.equal(known.log.created.length, 0);

  const unknown = setup({
    onSend: finished,
    onResume: () => {
      throw new AgentNotFoundError("weg");
    },
  });
  await unknown.host.handle(command({ resumeId: "agent-alt" }));
  assert.equal(unknown.log.created.length, 1);
  assert.ok(unknown.events.some((e) => e.type === "note"));
  assert.equal(unknown.events.at(-1).status, "finished");
});

test("lässt mehrere Agenten gleichzeitig laufen und bricht gezielt ab", async () => {
  const { host, events } = setup({ onSend: async () => endlessRun() });
  const first = host.handle(command({ agent: "chat:plan:a1", once: true }));
  const second = host.handle(command({ agent: "chat:plan:a2", once: true }));
  await nextTick();

  await host.handle({ type: "cancel", agent: "chat:plan:a1" });
  await first;
  const done = () => events.filter((e) => e.type === "done").map((e) => e.agent);
  assert.deepEqual(done(), ["chat:plan:a1"]);

  await host.handle({ type: "close", prefix: "chat:" });
  await second;
  assert.deepEqual(done(), ["chat:plan:a1", "chat:plan:a2"]);
});

test("schließt einmalige Agenten, bevor das Ende gemeldet wird", async () => {
  const { sdk, log } = fakeSdk({ onSend: finished });
  let disposedAtEnd;
  const host = createHost({
    sdk,
    emit: (event) => {
      if (event.type === "done") disposedAtEnd = log.disposed;
    },
  });
  await host.handle(command({ once: true }));
  assert.equal(disposedAtEnd, 1);
});

test("lehnt einen zweiten Auftrag an denselben Agenten ab", async () => {
  const { host, events } = setup({ onSend: async () => endlessRun() });
  const running = host.handle(command());
  await nextTick();
  await host.handle(command());
  assert.equal(events.at(-1).type, "note");

  await host.handle({ type: "cancel", agent: "chat:lead" });
  await running;
  assert.equal(events.at(-1).status, "cancelled");
});

test("bricht auch ab, während der Agent noch startet", async () => {
  let created;
  let sent = false;
  const { host, events } = setup({
    onCreate: () => new Promise((resolve) => (created = resolve)),
    onSend: async () => {
      sent = true;
      return endlessRun();
    },
  });
  const running = host.handle(command());
  await nextTick();
  await host.handle({ type: "cancel", agent: "chat:lead" });
  created();
  await running;

  assert.equal(sent, false);
  assert.equal(events.at(-1).status, "cancelled");
});

test("meldet einen abgelehnten Schlüssel und ist danach wieder bereit", async () => {
  let fail = true;
  const { host, events } = setup({
    onSend: async () => {
      if (fail) throw new AuthenticationError("Invalid API key");
      return finished();
    },
  });
  await host.handle(command());
  assert.equal(events.at(-1).kind, "auth");

  fail = false;
  await host.handle(command());
  assert.equal(events.at(-1).status, "finished");
});

test("übernimmt die Standardvariante eines Modells", () => {
  const params = [{ id: "effort", value: "medium" }];
  assert.deepEqual(
    toModel({
      id: "claude",
      displayName: "Claude",
      variants: [{ params: [] }, { isDefault: true, params }],
    }),
    { id: "claude", name: "Claude", params },
  );
  assert.deepEqual(toModel({ id: "x" }), { id: "x", name: "x", params: [] });
});
