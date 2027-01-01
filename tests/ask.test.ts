import { test } from "node:test";
import assert from "node:assert/strict";
import { askAnswer, askChats, askPrompt, leadMode, parsePlan, replacesPlan, withoutPlan } from "../src/plan.ts";
import type { PlanEntry } from "../src/types.ts";

test("Ask bleibt pro Chat unabhängig und der laufende Modus bleibt fest", () => {
  const mode = (id: string, count: number) => leadMode(askChats.has(id), count);
  assert.equal(mode("links", 1), "solo");
  askChats.add("links");
  const started = mode("links", 3);
  assert.equal(mode("links", 1), "ask");
  assert.equal(mode("rechts", 3), "planning");
  askChats.delete("links");
  assert.equal(started, "ask");
  assert.equal(mode("links", 3), "planning");
  assert.equal(mode("links", 1), "solo");
});

test("Ask bewahrt offene Pläne und zeigt gestreamte Planbeispiele als Text", () => {
  const plan: PlanEntry = { kind: "plan", id: "p", goal: "Test", tasks: [], status: "open" };
  assert.equal(replacesPlan("ask", plan), false);
  assert.equal(replacesPlan("planning", plan), true);
  assert.equal(replacesPlan("solo", plan), true);
  const answer = askAnswer(askAnswer("Beispiel\n```codlero-") + "plan\n{}\n```");
  assert.equal(withoutPlan(answer), answer);
  assert.ok(!parsePlan(answer, ["a1", "a2"]));
  assert.match(askPrompt("Warum?", [plan, { kind: "text", agent: "a1", text: "Kontextbeispiel" }]), /Kontextbeispiel[\s\S]*Warum\?/);
});
