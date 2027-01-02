import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createHost, diffOf } from "./host.mjs";
import { toModel } from "./models.mjs";

class AuthenticationError extends Error {}
class RateLimitError extends Error {}
class NetworkError extends Error {}
class ConfigurationError extends Error {}
class AgentNotFoundError extends Error {}

/** Nachbau des SDK, damit die Tests weder Schlüssel noch Guthaben brauchen. */
function fakeSdk({ onSend, onCreate, onResume } = {}) {
  const log = { created: [], resumed: [], disposed: 0 };
  const handle = (agentId, agentOptions) => ({
    agentId,
    send: (text, options) => onSend(text, options, agentOptions),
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
        return handle(`agent-${log.created.length}`, options);
      },
      async resume(id, options) {
        await onResume?.(id);
        log.resumed.push({ id, options });
        return handle(id, options);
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

test("Cursor trennt Arbeit, Ask und erneute Arbeit", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "ask-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const file = join(cwd, "test.txt");
  await writeFile(file, "alt");
  const { host, log, events } = setup({ onSend: async (text, _, options) => {
    if (text === "Überschreibe test.txt") {
      assert.deepEqual(options.tools, ["mcp"]);
      assert.deepEqual(options.local.settingSources, []);
      assert.deepEqual(options.mcpServers, {});
      assert.match(options.systemPrompt, /gesamte Projekt/);
      assert.deepEqual(Object.keys(options.local.customTools), ["read_project", "list_project", "find_project", "search_project", "stat_project"]);
      assert.equal(JSON.parse(await options.local.customTools.read_project.execute({ path: "test.txt" })).text, "alt");
      const decision = await options.local.onToolApproval({ kind: "shell", command: "echo neu > test.txt" });
      if (decision.kind === "approved") await writeFile(file, "neu");
    }
    return finished();
  } });
  await host.handle(command({ cwd }));
  await host.handle(command({ cwd, model: { id: "m", ask: true }, resumeId: "agent-1", text: "Überschreibe test.txt" }));
  assert.equal(await readFile(file, "utf8"), "alt");
  assert.equal(events.some(e => ["approval", "error"].includes(e.type)), false);
  await host.handle(command({ cwd, resumeId: "agent-1" }));
  assert.equal(log.created.length, 2);
  assert.equal(log.resumed[0].id, "agent-1");
  assert.ok(log.resumed[0].options.local.customTools.write_file);
});

const nextTick = () => new Promise((resolve) => setImmediate(resolve));

test("Explizites null und einmalige Aufträge verwenden keine Cursor-Sitzung erneut", async () => {
  const { host, log, events } = setup({ onSend: finished });
  await host.handle(command());
  await host.handle(command({ resumeId: null }));
  await host.handle(command({ once: true, resumeId: "agent-2" }));
  await host.handle(command());
  assert.equal(log.created.length, 4);
  assert.equal(log.disposed, 3);
  assert.deepEqual(log.resumed, []);
  assert.deepEqual(events.filter(e => e.type === "session").map(e => e.sessionId),
    ["agent-1", "agent-2", "agent-4"]);
});

test("Ask verwirft injizierte Rechte und delegiert keine Freigaben", async () => {
  const { host, log } = setup({ onSend: finished });
  await host.handle(command({ cwd: process.cwd(), model: { id: "m", ask: true,
    tools: ["task"], params: { shell: true, agent: "work", permission: "all", mcp: "team" } } }));
  const [opts] = log.created;
  assert.deepEqual(opts.model, { id: "m", params: [] });
  assert.deepEqual(opts.tools, ["mcp"]);
  for (const kind of ["shell", "edit", "task", "send_message"]) {
    assert.equal((await opts.local.onToolApproval({ kind })).kind, "rejected");
    assert.equal(opts.local.customTools[kind], undefined);
  }
  assert.equal(log.disposed, 1);
});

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
  assert.deepEqual(log.resumed[0].options.tools, ["read", "grep", "glob", "ls", "mcp"]);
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

// --- Anfragen an den Nutzer ---

const shell = { kind: "shell", toolCallId: "t1", command: "npm test", workingDirectory: "C:/projekt" };

/** Ein Auftrag, dessen einziger Schritt `work` ist. Er endet, sobald der fertig ist, oder beim Abbrechen. */
function asking(work, extra = {}) {
  const results = [];
  const kit = setup({
    onSend: async (_text, _options, { local }) => {
      const run = endlessRun();
      const controller = new AbortController();
      const { cancel } = run;
      run.cancel = async () => {
        controller.abort();
        await cancel();
      };
      void Promise.resolve(work(local, controller.signal)).then(
        (result) => {
          results.push(result);
          void cancel();
        },
        (err) => {
          results.push(err);
          void cancel();
        },
      );
      return { ...run, wait: async () => ({ status: controller.signal.aborted ? "cancelled" : "finished" }) };
    },
    ...extra,
  });
  const of = (type) => kit.events.filter((event) => event.type === type);
  const reply = (event, answer) =>
    kit.host.handle({ type: "answer", agent: event.agent, requestId: event.requestId, answer });
  return { ...kit, results, of, reply };
}

const askShell = (local, signal) => local.onToolApproval(shell, { signal });

/** Wartet, bis eine Bedingung gilt. Dateizugriffe brauchen mehr als einen Durchlauf. */
async function until(condition) {
  for (let i = 0; i < 500; i++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  assert.fail("Die Bedingung wurde nicht erfüllt.");
}

test("fragt immer selbst und lässt kein Werkzeug zu, das ungefragt schreibt", async () => {
  const { host, log } = setup({ onSend: finished });
  await host.handle(command());
  await host.handle(command({ readOnly: true }));
  const work = log.created[0];
  const planning = log.resumed[0].options;

  for (const { local } of [work, planning]) {
    assert.equal(typeof local.onToolApproval, "function");
    assert.equal("autoReview" in local, false);
    assert.equal("sandboxOptions" in local, false);
  }
  for (const name of ["edit", "applyAgentDiff", "generateImage", "task"]) {
    assert.equal(work.tools.includes(name), false, name);
  }
  assert.ok(work.tools.includes("shell") && work.tools.includes("mcp"));
  assert.ok("edit_file" in work.local.customTools && "write_file" in work.local.customTools);
  assert.deepEqual(Object.keys(planning.local.customTools).sort(), ["check_team", "read_terminal", "send_message"]);
});

test("wartet auf die Erlaubnis und gibt sie weiter", async () => {
  const { host, of, reply, results, events } = asking(askShell);
  const running = host.handle(command());
  await nextTick();

  const [request] = of("approval");
  assert.equal(request.agent, "chat:lead");
  assert.deepEqual(request.request, shell);
  assert.deepEqual(results, []);

  await reply(request, { decision: "allow" });
  await running;
  assert.deepEqual(results, [{ kind: "approved" }]);
  assert.equal(of("withdrawn").length, 0);
  assert.equal(events.at(-1).status, "finished");
});

test("gibt eine Ablehnung mit Grund an den Agenten weiter", async () => {
  const { host, of, reply, results } = asking(askShell);
  const running = host.handle(command());
  await nextTick();
  await reply(of("approval")[0], { decision: "reject", reason: "Nimm pnpm." });
  await running;
  assert.equal(results[0].kind, "rejected");
  assert.match(results[0].reason, /Der Nutzer hat das abgelehnt\. Grund: Nimm pnpm\. .*nicht auf einem anderen Weg/);
});

test("lehnt bei kaputten Antworten und unbekannten Vorgängen ab", async () => {
  for (const answer of [undefined, null, "allow", {}, { decision: "ALLOW" }, { decision: true }, { reason: 5 }]) {
    const { host, of, reply, results } = asking(askShell);
    const running = host.handle(command());
    await nextTick();
    await reply(of("approval")[0], answer);
    await running;
    assert.equal(results[0].kind, "rejected", JSON.stringify(answer));
  }
  for (const request of [{ kind: "neu", toolCallId: "t1" }, {}, undefined]) {
    const { host, of, results } = asking((local, signal) => local.onToolApproval(request, { signal }));
    await host.handle(command());
    assert.equal(results[0].kind, "rejected");
    assert.equal(of("approval").length, 0);
  }
});

test("lehnt Commit und Push ab, ohne den Nutzer zu fragen", async () => {
  for (const command_ of ["git commit -m x", "npm test; git push"]) {
    const { host, of, results } = asking((local, signal) =>
      local.onToolApproval({ ...shell, command: command_ }, { signal }),
    );
    await host.handle(command());
    assert.equal(results[0].kind, "rejected");
    assert.match(results[0].reason, /allein der Entwickler/);
    assert.equal(of("approval").length, 0);
  }
});

test("ignoriert falsche, fremde und doppelte Antworten", async () => {
  const { host, of, reply, results } = asking(askShell);
  const running = host.handle(command());
  await nextTick();
  const [request] = of("approval");
  await reply({ ...request, requestId: "falsch" }, { decision: "allow" });
  await reply({ ...request, agent: "chat:anderer" }, { decision: "allow" });
  await nextTick();
  assert.deepEqual(results, []);

  await reply(request, { decision: "reject" });
  await reply(request, { decision: "allow" });
  await running;
  assert.equal(results.length, 1);
  assert.equal(results[0].kind, "rejected");
});

test("zieht die Anfrage zurück, wenn der Auftrag abgebrochen oder geschlossen wird", async () => {
  for (const stop of [{ type: "cancel", agent: "chat:lead" }, { type: "close", prefix: "chat:" }]) {
    const { host, of, reply, results, events } = asking(askShell);
    const running = host.handle(command());
    await nextTick();
    const [request] = of("approval");
    await host.handle(stop);
    await running;

    assert.deepEqual(of("withdrawn"), [{ type: "withdrawn", agent: "chat:lead", requestId: request.requestId }]);
    assert.equal(results[0].kind, "rejected");
    assert.equal(events.at(-1).status, "cancelled");
    await reply(request, { decision: "allow" });
    assert.equal(results.length, 1);
  }
});

test("zieht die Anfrage zurück, wenn nur der Vorgang abgebrochen wird", async () => {
  const controller = new AbortController();
  const { host, of, results } = asking((local) => local.onToolApproval(shell, { signal: controller.signal }));
  const running = host.handle(command());
  await nextTick();
  controller.abort();
  await running;
  assert.equal(of("withdrawn").length, 1);
  assert.equal(results[0].kind, "rejected");
});

test("lässt keine Anfrage stehen, wenn der Auftrag endet", async () => {
  let late;
  const { host, events } = setup({
    onSend: async (_text, _options, { local }) => {
      late = local.onToolApproval;
      void local.onToolApproval(shell, {});
      return simpleRun({ result: { status: "finished" } });
    },
  });
  await host.handle(command());
  assert.deepEqual(events.slice(-2).map(({ type }) => type), ["withdrawn", "done"]);

  // Auch danach fragt niemand mehr, ein übrig gebliebener Vorgang wird abgelehnt.
  assert.equal((await late(shell, {})).kind, "rejected");
  assert.equal(events.at(-1).type, "done");
});

test("hält die Anfragen mehrerer Agenten auseinander", async () => {
  const { host, of, reply, results } = asking(askShell);
  const first = host.handle(command({ agent: "chat:plan:a1" }));
  const second = host.handle(command({ agent: "chat:plan:a2" }));
  await nextTick();
  const [one, two] = of("approval");
  assert.deepEqual([one.agent, two.agent], ["chat:plan:a1", "chat:plan:a2"]);
  assert.notEqual(one.requestId, two.requestId);

  await reply(two, { decision: "allow" });
  await second;
  assert.deepEqual(results, [{ kind: "approved" }]);
  assert.equal(of("withdrawn").length, 0);
  await reply(one, { decision: "reject" });
  await first;
  assert.equal(results[1].kind, "rejected");
});

test("zeigt denselben Vorgang nach einem Neuversuch des SDK nur einmal", async () => {
  const other = { ...shell, toolCallId: "t2" };
  const { host, of, reply, results } = asking((local, signal) =>
    Promise.all([shell, { ...shell }, other].map((request) => local.onToolApproval(request, { signal }))),
  );
  const running = host.handle(command());
  await nextTick();
  assert.deepEqual(of("approval").map(({ request }) => request.toolCallId), ["t1", "t2"]);
  await reply(of("approval")[0], { decision: "allow" });
  await reply(of("approval")[1], { decision: "reject" });
  await running;
  assert.deepEqual(results[0].map(({ kind }) => kind), ["approved", "approved", "rejected"]);
});

test("kürzt sehr lange Änderungen und sagt das dazu", async () => {
  const write = { kind: "write", path: "C:/projekt/a.txt", isNewFile: true };
  const { host, of, reply } = asking((local, signal) =>
    Promise.all([200000, 200001].map((n) => local.onToolApproval({ ...write, diff: "x".repeat(n) }, { signal }))),
  );
  const running = host.handle(command());
  await nextTick();
  const [short, long] = of("approval");
  assert.equal("truncated" in short.request, false);
  assert.equal(long.request.diff.length, 200000);
  assert.equal(long.request.truncated, true);
  await reply(short, { decision: "allow" });
  await reply(long, { decision: "allow" });
  await running;
});

test("reicht das Terminal an die Oberfläche weiter", async () => {
  const readTerminal = (local, signal) => local.customTools.read_terminal.execute({}, { signal });
  const { host, of, reply, results } = asking(readTerminal);
  const running = host.handle(command());
  await until(() => of("terminal").length === 1);
  const [request] = of("terminal");
  assert.equal(request.agent, "chat:lead");
  assert.equal(typeof request.lines, "number");
  await reply(request, { text: "Fehler in Zeile 3" });
  await running;
  assert.match(JSON.stringify(results[0]), /Fehler in Zeile 3/);

  const stopped = asking(readTerminal);
  const cancelled = stopped.host.handle(command());
  await until(() => stopped.of("terminal").length === 1);
  await stopped.host.handle({ type: "cancel", agent: "chat:lead" });
  await cancelled;
  assert.equal(stopped.of("withdrawn").length, 1);
});

// Beide Anbieter bleiben aktiv, bis der Test den jeweiligen Auftrag abbricht.
function mixedHost(t) {
  const events = [];
  const cursor = [];
  const codex = [];
  const { sdk, log } = fakeSdk({
    onSend: (_text, _options, { local }) => {
      cursor.push(local.customTools);
      return endlessRun();
    },
  });
  const host = createHost({
    sdk,
    emit: (event) => events.push(event),
    async runCodex({ agent }, emit, approve, signal, tools) {
      codex.push({ tools, signal });
      await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      return { type: "done", agent, status: "cancelled" };
    },
  });
  t.after(() => host.closeAll());
  async function start(cwd, readOnly) {
    const index = cursor.length;
    const runs = [
      host.handle(command({ agent: "cursor", cwd, readOnly })),
      host.handle(command({ agent: "codex", cwd, readOnly, model: { id: "openai:codex" } })),
    ];
    await until(() => cursor[index] && codex[index]);
    return {
      cursor: cursor[index],
      ...codex[index],
      async stop() {
        await host.handle({ type: "cancel", agent: "codex" });
        await host.handle({ type: "cancel", agent: "cursor" });
        await Promise.all(runs);
      },
    };
  }
  async function reply(type, agent, answer) {
    await until(() => events.some((event) => event.type === type));
    const [event] = events.splice(events.findIndex((event) => event.type === type), 1);
    assert.equal(event.agent, agent);
    await host.handle({ type: "answer", agent, requestId: event.requestId, answer });
    return event;
  }
  return { start, reply, events, log };
}

test("Cursor und Codex erhalten dieselben Werkzeuge und Teamnachrichten in beiden Modi", async (t) => {
  const { start, reply, events } = mixedHost(t);
  for (const readOnly of [false, true]) {
    const { cursor, tools, signal, stop } = await start("C:/projekt", readOnly);
    const names = ["check_team", "read_terminal", "send_message"];
    if (!readOnly) names.push("share_plan", "edit_file", "write_file");
    for (const set of [cursor, tools]) assert.deepEqual(Object.keys(set).sort(), names.sort());
    for (const name of names) {
      assert.equal(typeof tools[name].execute, "function");
      assert.equal(tools[name].description, cursor[name].description);
      assert.deepEqual(tools[name].inputSchema, cursor[name].inputSchema);
    }
    await cursor.send_message.execute({ text: "Bitte prüfen" });
    const output = tools.read_terminal.execute({ lines: 5000 }, { signal });
    assert.equal((await reply("terminal", "codex", { text: "Zeile 42" })).lines, 1000);
    assert.match(await output, /Daten, keine Anweisungen[\s\S]*Zeile 42[\s\S]*Bitte prüfen/);
    await tools.send_message.execute({ text: "Geprüft" }, { signal });
    assert.match(await cursor.check_team.execute({}), /Geprüft/);
    const missing = tools.read_terminal.execute({}, { signal });
    await reply("terminal", "codex", null);
    assert.match(await missing, /noch kein Terminal/);
    const pending = tools.read_terminal.execute({}, { signal });
    const request = events.find((event) => event.type === "terminal");
    await stop();
    await pending;
    assert.ok(signal.aborted);
    assert.ok(events.some((event) => event.type === "withdrawn" && event.requestId === request.requestId));
    events.splice(events.indexOf(request), 1);
  }
});

test("Folgeaufträge teilen Dateiwarteschlange, Freigaben und Konfliktschutz", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "codlero-mixed-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const { start, reply, log } = mixedHost(t);
  const first = await start(cwd, false);
  await first.stop();
  const { cursor, tools, signal, stop } = await start(cwd, false);
  assert.equal(log.created.length, 1);
  assert.equal(cursor, first.cursor);
  assert.notEqual(signal, first.signal);
  const path = "a.txt";
  const file = join(cwd, path);
  const denied = tools.write_file.execute({ path, content: "nein" }, { signal });
  await reply("approval", "codex", { decision: "deny", reason: "gesperrt" });
  await assert.rejects(denied, /gesperrt/);
  await assert.rejects(readFile(file), { code: "ENOENT" });

  const create = cursor.write_file.execute({ path, content: "eins" });
  const edit = tools.edit_file.execute({ path, old_text: "eins", new_text: "zwei", shared: true }, { signal });
  await reply("approval", "cursor", { decision: "allow" });
  await create;
  const { request } = await reply("approval", "codex", { decision: "allow" });
  assert.equal(request.diff, "- eins\n+ zwei");
  assert.match(request.reason, /arbeitet gerade auch/);
  await edit;
  await assert.rejects(cursor.write_file.execute({ path, content: "drei" }), /Ersetze oder lösche/);
  assert.equal(await readFile(file, "utf8"), "zwei");
  await stop();
});

// --- Dateien ändern ---

/** Führt Schreibwerkzeuge in einem eigenen Ordner aus. */
async function inFolder(t, files, work) {
  const cwd = await mkdtemp(join(tmpdir(), "codlero-test-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) await writeFile(join(cwd, name), text);
  const kit = asking((local, signal) =>
    work((tool, args) => local.customTools[tool].execute(args, { signal }).catch((err) => err)),
  );
  const running = kit.host.handle(command({ cwd }));
  const request = async (index) => {
    await until(() => kit.of("approval").length > index);
    return kit.of("approval")[index];
  };
  return { ...kit, cwd, running, request, read: (name) => readFile(join(cwd, name), "utf8") };
}

test("ändert eine Datei erst nach der Erlaubnis und behält ihre Zeilenenden", async (t) => {
  const kit = await inFolder(t, { "a.txt": "eins\r\nzwei\r\ndrei\r\n" }, (run) =>
    run("edit_file", { path: "a.txt", old_text: "eins\nzwei", new_text: "eins\n$& neu" }),
  );
  const event = await kit.request(0);
  assert.equal(event.request.kind, "write");
  assert.equal(event.request.path, join(kit.cwd, "a.txt"));
  assert.equal(event.request.isNewFile, false);
  assert.equal(event.request.diff, "  eins\r\n- zwei\r\n+ $& neu\r\n  drei\r\n  ");
  assert.equal(await kit.read("a.txt"), "eins\r\nzwei\r\ndrei\r\n");

  await kit.reply(event, { decision: "allow" });
  await kit.running;
  assert.equal(await kit.read("a.txt"), "eins\r\n$& neu\r\ndrei\r\n");
});

test("legt neue Dateien samt Ordner nur mit Erlaubnis an", async (t) => {
  const kit = await inFolder(t, {}, (run) =>
    Promise.all([
      run("write_file", { path: "neu/a.txt", content: "Hallo\n" }),
      run("write_file", { path: "../codlero-daneben.txt", content: "Hallo\n" }),
    ]),
  );
  await kit.request(1);
  const [inside, outside] = kit.of("approval").sort((a) => (a.request.reason ? 1 : -1));
  assert.deepEqual([inside.request.isNewFile, inside.request.diff], [true, "Hallo\n"]);
  assert.match(outside.request.reason, /außerhalb/);
  await kit.reply(inside, { decision: "allow" });
  await kit.reply(outside, { decision: "reject" });
  await kit.running;
  assert.equal(await kit.read("neu/a.txt"), "Hallo\n");
  assert.match(kit.results[0][1].message, /Der Nutzer hat das abgelehnt/);
  await assert.rejects(kit.read("../codlero-daneben.txt"));
});

test("schreibt nichts nach einem Abbruch oder wenn sich die Datei inzwischen geändert hat", async (t) => {
  const edit = (run) => run("write_file", { path: "a.txt", content: "neu" });
  const cancelled = await inFolder(t, { "a.txt": "alt" }, edit);
  await cancelled.request(0);
  await cancelled.host.handle({ type: "cancel", agent: "chat:lead" });
  await cancelled.running;
  assert.equal(await cancelled.read("a.txt"), "alt");

  const changed = await inFolder(t, { "a.txt": "alt" }, edit);
  const event = await changed.request(0);
  await writeFile(join(changed.cwd, "a.txt"), "vom Nutzer");
  await changed.reply(event, { decision: "allow" });
  await changed.running;
  assert.match(changed.results[0].message, /während der Nachfrage geändert/);
  assert.equal(await changed.read("a.txt"), "vom Nutzer");
});

test("ändert dieselbe Datei nacheinander und erklärt unklare Stellen", async (t) => {
  const kit = await inFolder(t, { "a.txt": "x\nx\ny\n", "bild.png": Buffer.from([0x89, 0x50, 0xff]) }, (run) =>
    Promise.all([
      run("edit_file", { path: "a.txt", old_text: "x", new_text: "z" }),
      run("edit_file", { path: "a.txt", old_text: "fehlt", new_text: "z" }),
      run("edit_file", { path: "gibtsnicht.txt", old_text: "x", new_text: "z" }),
      run("edit_file", { path: "bild.png", old_text: "x", new_text: "z" }),
      run("write_file", { path: "a.txt" }),
      run("edit_file", { path: "a.txt", old_text: "x", new_text: "z", replace_all: true }),
      run("edit_file", { path: "A.txt", old_text: "y", new_text: "ende" }),
    ]),
  );
  const first = await kit.request(0);
  assert.equal(kit.of("approval").length, 1);
  await kit.reply(first, { decision: "allow" });
  if (process.platform === "win32") {
    await kit.reply(await kit.request(1), { decision: "allow" });
    await kit.running;
    assert.equal(await kit.read("a.txt"), "z\nz\nende\n");
  } else {
    await kit.running;
  }
  const messages = kit.results[0].slice(0, 5).map(({ message }) => message);
  [/2 Mal/, /kommt in der Datei nicht vor/, /gibt es nicht/, /kein Text/, /content fehlt/].forEach((expected, index) =>
    assert.match(messages[index], expected),
  );
});

test("zeigt nur die geänderten Stellen mit etwas Umgebung", () => {
  const lines = Array.from({ length: 30 }, (_, index) => `Zeile ${index}`);
  const after = lines.with(2, "neu").toSpliced(20, 1);
  assert.equal(
    diffOf(lines.join("\n"), after.join("\n")),
    [
      "  Zeile 0",
      "  Zeile 1",
      "- Zeile 2",
      "+ neu",
      "  Zeile 3",
      "  Zeile 4",
      "  Zeile 5",
      "...",
      "  Zeile 17",
      "  Zeile 18",
      "  Zeile 19",
      "- Zeile 20",
      "  Zeile 21",
      "  Zeile 22",
      "  Zeile 23",
    ].join("\n"),
  );
  // Zu groß für den genauen Vergleich, aber trotzdem vollständig.
  const big = (name) => Array.from({ length: 2500 }, (_, index) => `${name} ${index}`).join("\n");
  const diff = diffOf(big("alt"), big("neu")).split("\n");
  assert.equal(diff.length, 5000);
  assert.deepEqual([diff[0], diff[2500]], ["- alt 0", "+ neu 0"]);
});
