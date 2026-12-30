import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_MODEL,
  MAX_AGENTS,
  MAX_PANES,
  addAgent,
  addText,
  addTool,
  newChat,
  repair,
  samePath,
  savedPanes,
  titleFrom,
} from "../src/chat.ts";
import {
  PLAN_MARKER,
  describeOutcome,
  parsePlan,
  planningPrompt,
  requestText,
  soloPrompt,
  startHint,
  withoutPlan,
  workerPrompt,
} from "../src/plan.ts";
import type { Entry, Outcome, PlanEntry } from "../src/types.ts";

const block = (value: unknown) => `Erst so, dann so.\n\n${PLAN_MARKER}\n${JSON.stringify(value)}\n\`\`\``;

test("liest den Plan und blendet ihn im Text aus", () => {
  const text = block({ tasks: [{ agent: "a1", title: "UI", instructions: "Nutze ```html Blöcke```" }] });
  assert.deepEqual(parsePlan(text, ["a1", "a2"]), [
    { agent: "a1", title: "UI", instructions: "Nutze ```html Blöcke```" },
  ]);
  assert.equal(withoutPlan(text), "Erst so, dann so.");
});

test("eine reine Antwort ist kein Plan", () => {
  assert.equal(parsePlan("Das Projekt nutzt Rust.", ["a1"]), null);
});

test("fasst Aufgaben desselben Agenten zusammen", () => {
  const tasks = parsePlan(
    block({
      tasks: [
        { agent: "a1", title: "A", instructions: "eins" },
        { agent: "a1", title: "B", instructions: "zwei" },
      ],
    }),
    ["a1"],
  );
  assert.equal(tasks?.length, 1);
  assert.match(tasks![0].instructions, /eins[\s\S]*zwei/);
});

test("lehnt kaputte Pläne ab", () => {
  assert.throws(() => parsePlan(`${PLAN_MARKER}\n{kaputt\n\`\`\``, ["a1"]), /nicht lesbar/);
  assert.throws(() => parsePlan(block({ tasks: [] }), ["a1"]), /keine Aufgaben/);
  assert.throws(() => parsePlan(block({ tasks: [{ agent: "a1" }] }), ["a1"]), /unvollständig/);
  assert.throws(
    () => parsePlan(block({ tasks: [{ agent: "a9", title: "x", instructions: "x" }] }), ["a1"]),
    /a9/,
  );
});

test("Aufträge nennen Ziel, Team und die Aufgaben der anderen", () => {
  const chat = newChat();
  chat.agents = addAgent(chat.agents);
  assert.match(planningPrompt("Baue eine Uhr", chat.agents), /a2: Agent 2[\s\S]*Baue eine Uhr/);

  const plan: PlanEntry = {
    kind: "plan",
    id: "p",
    goal: "Baue eine Uhr",
    status: "open",
    tasks: [
      { agent: "a1", title: "HTML", instructions: "Seite" },
      { agent: "a2", title: "CSS", instructions: "Stil" },
    ],
  };
  const prompt = workerPrompt(plan, plan.tasks[0]);
  assert.match(prompt, /Deine Aufgabe: HTML/);
  assert.match(prompt, /Agent 2: CSS/);
});

test("Aufträge erwähnen Bilder nur, wenn welche dabei sind", () => {
  const { agents } = newChat();
  assert.doesNotMatch(planningPrompt("Baue eine Uhr", agents), /Bild/);
  assert.match(planningPrompt("Baue eine Uhr", agents, true), /angehängten Bilder[\s\S]*Baue eine Uhr/);

  // Pläne aus älteren Chats haben das Feld nicht.
  const plan: PlanEntry = {
    kind: "plan",
    id: "p",
    goal: "Baue eine Uhr",
    status: "open",
    tasks: [{ agent: "a1", title: "HTML", instructions: "Seite" }],
  };
  assert.doesNotMatch(workerPrompt(plan, plan.tasks[0]), /Bild/);
  assert.doesNotMatch(workerPrompt({ ...plan, images: [] }, plan.tasks[0]), /Bild/);
  const images = [{ id: "b1", mimeType: "image/png" }];
  assert.match(workerPrompt({ ...plan, images }, plan.tasks[0]), /angehängten Bilder/);
});

test("eine Nachricht nur mit Bildern bekommt Titel und Ersatztext", () => {
  assert.equal(titleFrom(""), "Bild");
  assert.match(requestText(""), /nur Bilder/);
  assert.equal(requestText("Hallo"), "Hallo");
});

test("ein einzelner Agent erfährt nur von einem anderen Chat, wenn einer arbeitet", () => {
  assert.doesNotMatch(soloPrompt("Baue eine Uhr", false), /anderer Chat/);
  const prompt = soloPrompt("Baue eine Uhr", true);
  assert.match(prompt, /^Baue eine Uhr\n/);
  assert.match(prompt, /anderer Chat ändert hier gleichzeitig Dateien/);
  assert.match(prompt, /check_team[\s\S]*share_plan[\s\S]*send_message/);
  assert.match(prompt, /direkt vor dem Ändern neu/);
  assert.match(prompt, /fremde Änderungen nicht zurück/);
  assert.match(prompt, /reset, checkout, stash, clean/);
});

test("jeder Auftrag überlässt Commit und Push dem Entwickler", () => {
  const { agents } = newChat();
  const tasks = [{ agent: "a1", title: "HTML", instructions: "Seite" }];
  const plan: PlanEntry = { kind: "plan", id: "p", goal: "Baue eine Uhr", status: "open", tasks };
  assert.match(soloPrompt("Baue eine Uhr", false), /^Baue eine Uhr\n[\s\S]*Committe und pushe nichts/);
  assert.match(soloPrompt("Baue eine Uhr", true), /Committe und pushe nichts/);
  assert.match(workerPrompt(plan, tasks[0]), /Committe und pushe nichts/);
  assert.match(planningPrompt("Baue eine Uhr", agents), /kein Committen und kein Pushen/);
  for (const isRepo of [true, false]) assert.match(startHint({ isRepo, changes: 0 }, false), /pushen kannst nur du/);
});

test("der Hinweis vor dem Start warnt vor halbfertigen Änderungen anderer Chats", () => {
  const states = [
    { isRepo: false, changes: 0 },
    { isRepo: true, changes: 3 },
    { isRepo: true, changes: 0 },
  ];
  for (const state of states) {
    assert.doesNotMatch(startHint(state, false), /anderer Chat/);
    assert.match(startHint(state, true), /anderer Chat[\s\S]*halbfertige Änderungen/);
  }
  assert.match(startHint(states[1], false), /\(3\)/);
});

test("eine gescheiterte Übernahme nennt Grund und Branch", () => {
  const failed: Outcome = {
    agentId: "a2",
    status: "failed",
    branch: "codlero/c1-p1-a2",
    files: ["a.txt"],
    message: "Im Projektordner sind offene Änderungen: a.txt",
  };
  const text = describeOutcome(failed);
  assert.match(text, /^Agent 2: /);
  assert.match(text, /liegt auf dem Branch codlero\/c1-p1-a2\. Im Projektordner sind offene Änderungen: a\.txt$/);
  // Ließ sich die Arbeit nicht sichern, liegt sie auch auf keinem Branch.
  assert.doesNotMatch(describeOutcome({ ...failed, branch: "" }), /Branch/);
});

test("vergleicht Pfade unter Windows ohne Groß- und Kleinschreibung", () => {
  assert.ok(samePath("C:\\Projekte\\Uhr", "c:/projekte/uhr/"));
  assert.ok(samePath("\\\\Server\\Uhr", "\\\\server\\uhr"));
  assert.ok(!samePath("C:\\Projekte\\Uhr", "C:\\Projekte\\Uhr2"));
  assert.ok(!samePath("", "C:\\Projekte"));
  assert.ok(!samePath("/home/Uhr", "/home/uhr"));
  assert.ok(samePath("/home/uhr/", "/home/uhr"));
});

test("vergibt fortlaufende Agenten bis zur Obergrenze", () => {
  let agents = newChat().agents;
  agents = addAgent(addAgent(agents)).filter(({ id }) => id !== "a2");
  assert.deepEqual(addAgent(agents).map(({ id }) => id), ["a1", "a3", "a4"]);
  for (let i = 0; i < 10; i++) agents = addAgent(agents);
  assert.equal(agents.length, MAX_AGENTS);
});

test("ein neuer Chat übernimmt Modelle und Reihenfolge, zählt die Agenten aber ab a1", () => {
  const model = (id: string) => ({ id, name: id.toUpperCase(), params: [{ id: "effort", value: "high" }] });
  const from = {
    projectPath: "C:\\Uhr",
    projectName: "Uhr",
    agents: [
      { id: "a8", model: model("x") },
      { id: "a9", model: model("y") },
    ],
  };
  const before = structuredClone(from);
  const chat = newChat(from);
  assert.deepEqual(chat.agents, [
    { id: "a1", model: model("x") },
    { id: "a2", model: model("y") },
  ]);
  assert.equal(chat.projectPath, from.projectPath);
  assert.deepEqual(addAgent(chat.agents).at(-1), { id: "a3", model: model("y") });

  // Die Modelle sind Kopien, Änderungen im neuen Chat erreichen den alten nicht.
  chat.agents[0].model.params[0].value = "low";
  assert.deepEqual(from, before);
});

test("ein neuer Chat ohne Vorgabe hat genau einen Agenten a1", () => {
  const expected = [{ id: "a1", model: DEFAULT_MODEL }];
  assert.deepEqual(newChat().agents, expected);
  assert.deepEqual(newChat({ projectPath: "", projectName: "", agents: [] }).agents, expected);
});

test("ordnet gleichzeitige Ausgaben dem richtigen Agenten zu", () => {
  const entries: Entry[] = [{ kind: "user", text: "Los" }];
  addText(entries, "a1", "Hal");
  addText(entries, "a2", "Moin");
  addText(entries, "a1", "lo");
  addTool(entries, "a1", "1", "read", "running");
  addTool(entries, "a1", "2", "edit", "running");
  addTool(entries, "a1", "1", "read", "completed");
  addText(entries, "a1", "Fertig");
  assert.deepEqual(entries.slice(1), [
    { kind: "text", agent: "a1", text: "Hallo" },
    { kind: "text", agent: "a2", text: "Moin" },
    {
      kind: "tools",
      agent: "a1",
      calls: [
        { callId: "1", name: "read", status: "completed" },
        { callId: "2", name: "edit", status: "running" },
      ],
    },
    { kind: "text", agent: "a1", text: "Fertig" },
  ]);

  entries.push({ kind: "user", text: "Weiter" });
  addText(entries, "a1", "Neu");
  assert.deepEqual(entries.at(-1), { kind: "text", agent: "a1", text: "Neu" });
});

test("markiert unterbrochene Arbeit nach einem Neustart", () => {
  const chat = newChat();
  addTool(chat.entries, "a1", "1", "shell", "running");
  chat.entries.push({ kind: "plan", id: "p", goal: "", tasks: [], status: "running" });
  const [tools, plan] = repair(chat).entries;
  assert.equal(tools.kind === "tools" && tools.calls[0].status, "stopped");
  assert.equal(plan.kind === "plan" && plan.status, "interrupted");
});

test("öffnet nebeneinander nur Chats, die es noch gibt, jeden einmal und in derselben Reihenfolge", () => {
  assert.deepEqual(savedPanes('["c","weg","a","c"]', ["a", "b", "c"]), ["c", "a"]);
  const many = ["1", "2", "3", "4", "5", "6"];
  assert.equal(savedPanes(JSON.stringify(many), many).length, MAX_PANES);
  for (const stored of [null, "", "{kaputt", '"a"', "null", "[1, null]"]) {
    assert.deepEqual(savedPanes(stored, ["a"]), [], String(stored));
  }
});

test("kürzt lange Titel", () => {
  assert.equal(titleFrom("Baue eine Uhr\nmit Zeigern"), "Baue eine Uhr");
  assert.equal(titleFrom("x".repeat(80)).length, 48);
});
