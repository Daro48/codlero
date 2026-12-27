import { agentName, withoutPlan } from "./plan.ts";
import type { Chat, Entry, PlanEntry } from "./types.ts";

export type PlanActions = {
  start: (plan: PlanEntry) => void;
  discard: (plan: PlanEntry) => void;
  merge: (plan: PlanEntry) => void;
  /** Hinweis, was der Start am Git-Stand des Projekts ändert. */
  gitHint: () => Promise<string>;
};

export function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

export function button(label: string, className: string, onClick: () => void): HTMLButtonElement {
  const node = make("button", className, label);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}

const PLAN_STATUS: Record<PlanEntry["status"], string> = {
  open: "Wartet auf deine Bestätigung",
  running: "Das Team arbeitet",
  done: "Abgeschlossen",
  interrupted: "Unterbrochen",
  discarded: "Verworfen",
};

function renderPlan(node: HTMLElement, plan: PlanEntry, actions: PlanActions) {
  node.className = "plan";
  node.dataset.status = plan.status;
  const list = make("ul");
  for (const task of plan.tasks) {
    const item = make("li");
    const details = make("details");
    const summary = make("summary");
    summary.append(make("strong", "", agentName(task.agent)), ` ${task.title}`);
    details.append(summary, make("p", "message", task.instructions));
    item.append(details);
    list.append(item);
  }
  node.replaceChildren(make("strong", "", "Plan"), make("span", "status", PLAN_STATUS[plan.status]), list);

  if (plan.status === "open") {
    const hint = make("p", "hint");
    void actions.gitHint().then((text) => (hint.textContent = text));
    const row = make("div", "row");
    row.append(
      button("Plan starten", "primary", () => actions.start(plan)),
      button("Verwerfen", "quiet", () => actions.discard(plan)),
    );
    node.append(hint, make("p", "hint", "Willst du etwas ändern, schreib es einfach in den Chat."), row);
  } else if (plan.status === "interrupted") {
    const row = make("div", "row");
    row.append(button("Bisherige Ergebnisse übernehmen", "primary", () => actions.merge(plan)));
    node.append(make("p", "hint", "Die Arbeitskopien der Agenten sind noch da."), row);
  }
}

export function renderEntry(node: HTMLElement, chat: Chat, entry: Entry, actions: PlanActions) {
  const label = (agent: string) => (chat.agents.length > 1 || agent !== "a1" ? agentName(agent) : "");
  node.hidden = false;
  switch (entry.kind) {
    case "user":
      node.className = "message user";
      node.textContent = entry.text;
      break;
    case "text": {
      const text = withoutPlan(entry.text);
      node.className = "message agent";
      node.hidden = !text.trim();
      node.replaceChildren(text);
      if (label(entry.agent)) node.prepend(make("span", "agent-label", label(entry.agent)));
      break;
    }
    case "tools": {
      const counts = new Map<string, number>();
      for (const { name } of entry.calls) counts.set(name, (counts.get(name) ?? 0) + 1);
      const text = [...counts].map(([name, n]) => (n > 1 ? `${name} ×${n}` : name)).join(", ");
      node.className = "tool";
      node.dataset.status = entry.calls.some(({ status }) => status === "running") ? "running" : "idle";
      node.textContent = [label(entry.agent), text].filter(Boolean).join(": ");
      break;
    }
    case "note":
      node.className = entry.error ? "note error" : "note";
      node.textContent = entry.text;
      break;
    case "plan":
      renderPlan(node, entry, actions);
      break;
  }
}
