import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createHost } from "./host.mjs";

/** Mehrere Agenten in einem Ordner. Ihre Werkzeuge ruft der Test selbst auf, bis er sie beendet. */
async function team(t, files = {}) {
  const cwd = await mkdtemp(join(tmpdir(), "codlero-team-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) await writeFile(join(cwd, name), text);

  const events = [];
  const opened = [];
  const sdk = {
    AgentNotFoundError: class extends Error {},
    Agent: {
      async create(options) {
        return {
          agentId: "x",
          async send() {
            let stop;
            const stopped = new Promise((resolve) => (stop = resolve));
            opened.push({ options, stop });
            return { async *stream() { await stopped; }, wait: async () => ({ status: "finished" }), cancel: async () => stop() };
          },
          async [Symbol.asyncDispose]() {},
        };
      },
    },
  };
  /** Beantwortet Anfragen sofort, solange `auto` gilt. */
  const settings = { auto: true };
  const allow = ({ agent, requestId }) => host.handle({ type: "answer", agent, requestId, answer: { decision: "allow" } });
  const host = createHost({
    sdk,
    emit: (event) => {
      events.push(event);
      if (event.type === "approval" && settings.auto) setImmediate(() => allow(event));
    },
  });

  async function start(agent, title, extra = {}) {
    const before = opened.length;
    const running = host.handle({
      type: "send", agent, cwd, project: cwd, title, task: `${title} bauen`,
      apiKey: "k", model: { id: "m" }, text: "Los", ...extra,
    });
    while (opened.length === before) await new Promise((resolve) => setImmediate(resolve));
    const { options, stop } = opened[before];
    const tools = options.local.customTools;
    return {
      tools,
      local: options.local,
      use: (name, args = {}) => tools[name].execute(args, {}).catch((err) => err.message),
      end: () => (stop(), running),
    };
  }
  const notes = (agent) => events.filter((e) => e.type === "note" && e.agent === agent).map((e) => e.text);
  return { cwd, host, start, events, notes, settings, allow, read: (name) => readFile(join(cwd, name), "utf8") };
}

test("zeigt, wer woran arbeitet, und meldet Anfang und Ende", async (t) => {
  const kit = await team(t);
  const one = await kit.start("c1:lead", "Login");
  assert.equal(await one.use("check_team"), "Gerade arbeitet hier kein anderer Agent.");

  const two = await kit.start("c2:lead", "Suche");
  await kit.start("c3:lead", "Fremd", { project: join(kit.cwd, "anderes") });
  await two.use("share_plan", { summary: "Suchfeld", files: ["src/suche.ts"] });
  await two.use("write_file", { path: "neu.ts", content: "x" });

  const seen = await one.use("check_team");
  assert.match(seen, /#2 „Suche“[\s\S]*Auftrag: Suche bauen[\s\S]*Vorhaben: Suchfeld[\s\S]*src\/suche\.ts[\s\S]*Schon geändert: neu\.ts/);
  assert.match(seen, /#2 „Suche“ hat angefangen/);
  assert.doesNotMatch(seen, /Fremd/);
  // Jede Neuigkeit kommt nur einmal an.
  assert.doesNotMatch(await one.use("check_team"), /hat angefangen/);

  await two.end();
  assert.match(await one.use("check_team"), /kein anderer Agent[\s\S]*#2 „Suche“ arbeitet nicht mehr\. Geändert: neu\.ts/);
});

test("lässt Agenten einander schreiben und zeigt es dem Nutzer", async (t) => {
  const kit = await team(t);
  const one = await kit.start("c1:lead", "Login");
  const two = await kit.start("c2:lead", "Suche");
  await one.use("check_team");

  const answer = one.use("check_team", { wait_seconds: 60 });
  assert.equal(await two.use("send_message", { text: "Heißt es login()?", to: 1 }), "Zugestellt an #1 „Login“.");
  assert.match(await answer, /Nachricht von #2 „Suche“: Heißt es login\(\)\?/);
  assert.deepEqual(kit.notes("c1:lead"), ["Nachricht von #2 „Suche“: Heißt es login()?"]);
  assert.deepEqual(kit.notes("c2:lead"), ["Nachricht an #1 „Login“: Heißt es login()?"]);

  assert.match(await two.use("send_message", { text: "Hallo", to: 9 }), /arbeitet nicht mehr/);
  assert.match(await two.use("send_message", { text: " " }), /text fehlt/);
});

test("Abbrechen beendet das Warten auf Nachrichten", async (t) => {
  const kit = await team(t);
  const one = await kit.start("c1:lead", "Login");
  await kit.start("c2:lead", "Suche");
  await one.use("check_team");
  const waiting = one.use("check_team", { wait_seconds: 60 });
  await kit.host.handle({ type: "cancel", agent: "c1:lead" });
  await waiting;
});

test("zwei Chats ändern dieselbe Datei erst nach Absprache und nur an ihrer Stelle", async (t) => {
  const kit = await team(t, { "a.txt": "eins\nzwei\ndrei\n" });
  const one = await kit.start("c1:lead", "Login");
  const two = await kit.start("c2:lead", "Suche");
  await one.use("edit_file", { path: "a.txt", old_text: "eins", new_text: "EINS" });

  const edit = { path: "A.TXT", old_text: "drei", new_text: "DREI" };
  if (process.platform !== "win32") edit.path = "a.txt";
  assert.match(await two.use("edit_file", edit), /arbeitet gerade auch #1 „Login“[\s\S]*shared: true/);
  assert.match(await two.use("write_file", { path: "a.txt", content: "alles neu" }), /Ersetze oder lösche/);
  const removal = await two.local.onToolApproval({ kind: "delete", path: join(kit.cwd, "a.txt") }, {});
  assert.equal(removal.kind, "rejected");
  assert.equal(await kit.read("a.txt"), "EINS\nzwei\ndrei\n");

  assert.match(await two.use("edit_file", { ...edit, shared: true }), /wurde geändert/);
  assert.match(kit.events.filter((e) => e.type === "approval").at(-1).request.reason, /#1 „Login“/);
  // Danach arbeiten beide daran, und der erste erfährt es.
  assert.match(await one.use("edit_file", { path: "a.txt", old_text: "zwei", new_text: "ZWEI" }), /#2 „Suche“ hat a\.txt geändert/i);
  assert.equal(await kit.read("a.txt"), "EINS\nZWEI\nDREI\n");

  await one.end();
  await two.use("write_file", { path: "a.txt", content: "alles neu" });
  assert.equal(await kit.read("a.txt"), "alles neu");
});

test("wer zuerst ankündigt, hat Vortritt, auch für ganze Ordner", async (t) => {
  const kit = await team(t, { "a.txt": "x" });
  const one = await kit.start("c1:lead", "Login");
  const two = await kit.start("c2:lead", "Suche");
  assert.equal(await one.use("share_plan", { summary: "Umbau", files: ["src/", "a.txt"] }).then((s) => s.split("\n")[0]), "Die anderen wissen Bescheid.");
  assert.match(await two.use("share_plan", { summary: "Suche", files: ["src/neu.ts", "b.txt"] }), /src\/neu\.ts: #1 „Login“/);
  assert.match(await two.use("write_file", { path: "src/neu.ts", content: "x" }), /arbeitet gerade auch #1/);
  // Der erste wird durch die zweite Ankündigung nicht gebremst.
  assert.match(await one.use("edit_file", { path: "a.txt", old_text: "x", new_text: "y" }), /wurde geändert/);
});

test("Änderungen aus zwei Chats warten aufeinander, Abbrechen löst das Warten", async (t) => {
  const kit = await team(t, { "a.txt": "eins\nzwei\n" });
  kit.settings.auto = false;
  const approvals = () => kit.events.filter((e) => e.type === "approval");
  const until = async (count) => {
    while (approvals().length < count) await new Promise((resolve) => setTimeout(resolve, 2));
  };
  const one = await kit.start("c1:lead", "Login");
  const two = await kit.start("c2:lead", "Suche");
  const three = await kit.start("c3:lead", "Doku");
  const first = one.use("edit_file", { path: "a.txt", old_text: "eins", new_text: "EINS" });
  await until(1);
  const second = two.use("edit_file", { path: "a.txt", old_text: "zwei", new_text: "ZWEI", shared: true });
  const third = three.use("edit_file", { path: "a.txt", old_text: "zwei", new_text: "3", shared: true });
  await kit.host.handle({ type: "cancel", agent: "c3:lead" });
  assert.match(await third, /beendet, bevor die Datei frei war/);
  assert.equal(approvals().length, 1);

  await kit.allow(approvals()[0]);
  await first;
  await until(2);
  // Der zweite sieht in seiner Anfrage schon den neuen Stand.
  assert.match(approvals()[1].request.diff, / {2}EINS/);
  await kit.allow(approvals()[1]);
  assert.match(await second, /wurde geändert/);
  assert.equal(await kit.read("a.txt"), "EINS\nZWEI\n");
});

test("eigene Kopien bremsen sich nicht, Planende können nur nachsehen und schreiben", async (t) => {
  const kit = await team(t, { "a.txt": "x" });
  const copy = await mkdtemp(join(tmpdir(), "codlero-copy-"));
  t.after(() => rm(copy, { recursive: true, force: true }));
  await writeFile(join(copy, "a.txt"), "x");

  const one = await kit.start("c1:lead", "Login");
  const worker = await kit.start("c2:p1:a1", "Suche, Agent 1", { cwd: copy });
  await one.use("edit_file", { path: "a.txt", old_text: "x", new_text: "y" });
  assert.match(await worker.use("edit_file", { path: "a.txt", old_text: "x", new_text: "z" }), /wurde geändert/);
  assert.match(await one.use("check_team"), /eigenen Kopie/);

  const planner = await kit.start("c3:lead", "Plan", { readOnly: true });
  assert.deepEqual(Object.keys(planner.tools).sort(), ["check_team", "read_terminal", "send_message"]);
});
