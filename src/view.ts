import { agentName, withoutPlan } from "./plan.ts";
import type { Chat, Entry, ImageRef, PlanEntry } from "./types.ts";
import { type Block, splitBlocks, splitInline } from "./ui-code.ts";

export type PlanActions = {
  start: (plan: PlanEntry) => void;
  discard: (plan: PlanEntry) => void;
  merge: (plan: PlanEntry) => void;
  /** Hinweis, was der Start am Git-Stand des Projekts ändert. */
  gitHint: () => Promise<string>;
};

export type EntryActions = PlanActions & {
  /** Zeichnet die Bilder einer Nachricht. */
  images: (chatId: string, images: ImageRef[]) => HTMLElement;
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

// --- Antworten mit Code ---

/** Was in einer Antwort gerade gezeichnet ist, damit beim Schreiben nur Neues neu entsteht. */
const drawn = new WeakMap<HTMLElement, Block[]>();

function codeBlock(): HTMLElement {
  const node = make("div", "code");
  const code = make("code");
  const copy = button("Kopieren", "quiet", async () => {
    try {
      await navigator.clipboard.writeText(code.textContent ?? "");
      copy.textContent = "Kopiert";
    } catch (err) {
      console.error(err);
      copy.textContent = "Nicht kopiert";
    }
    window.setTimeout(() => (copy.textContent = "Kopieren"), 1500);
  });
  copy.title = "Code in die Zwischenablage kopieren";
  const head = make("div", "code-head");
  head.append(make("span", "code-language"), copy);
  const pre = make("pre");
  pre.append(code);
  node.append(head, pre);
  return node;
}

function fillBlock(node: HTMLElement, block: Block) {
  if (block.kind === "code") {
    node.querySelector(".code-language")!.textContent = block.language || "Code";
    node.querySelector("code")!.textContent = block.text;
  } else {
    node.replaceChildren(...splitInline(block.text).map(({ code, text }) => (code ? make("code", "", text) : text)));
  }
}

/** Zeichnet eine Antwort. Fertige Blöcke bleiben stehen, damit Auswahl und Kopieren-Knopf erhalten bleiben. */
function renderAnswer(root: HTMLElement, text: string) {
  const before = drawn.get(root) ?? [];
  const blocks = splitBlocks(text);
  blocks.forEach((block, index) => {
    const old = before[index];
    if (old && JSON.stringify(old) === JSON.stringify(block)) return;
    let node = root.children[index] as HTMLElement | undefined;
    if (!node || old?.kind !== block.kind) {
      const fresh = block.kind === "code" ? codeBlock() : make("div", "text");
      if (node) node.replaceWith(fresh);
      else root.append(fresh);
      node = fresh;
    }
    fillBlock(node, block);
  });
  while (root.children.length > blocks.length) root.lastElementChild!.remove();
  drawn.set(root, blocks);
}

// --- Einträge ---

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
  const head = make("div", "plan-head");
  head.append(make("strong", "", "Plan"), make("span", "status", PLAN_STATUS[plan.status]));
  node.replaceChildren(head, list);

  if (plan.status === "open") {
    const hint = make("p", "hint git-hint");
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

export function renderEntry(node: HTMLElement, chat: Chat, entry: Entry, actions: EntryActions) {
  const label = (agent: string) => (chat.agents.length > 1 || agent !== "a1" ? agentName(agent) : "");
  node.hidden = false;
  switch (entry.kind) {
    case "user":
      node.className = "message user";
      node.textContent = entry.text;
      if (entry.images?.length) {
        const text = entry.text ? [make("div", "", entry.text)] : [];
        node.replaceChildren(...text, actions.images(chat.id, entry.images));
      }
      break;
    case "text": {
      const text = withoutPlan(entry.text);
      node.className = "message agent";
      node.hidden = !text.trim();
      if (!node.firstChild) node.append(make("span", "agent-label"), make("div", "answer"));
      const name = node.querySelector<HTMLElement>(".agent-label")!;
      name.textContent = label(entry.agent);
      name.hidden = !name.textContent;
      renderAnswer(node.querySelector<HTMLElement>(".answer")!, text);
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
