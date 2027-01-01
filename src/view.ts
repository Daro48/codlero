/// <reference types="vite/client" />
import { openUrl } from "@tauri-apps/plugin-opener";
import "./markdown.css";
import { agentName, withoutPlan } from "./plan.ts";
import type { Chat, Entry, ImageRef, PlanEntry } from "./types.ts";
import { type Block, type Inline, splitBlocks, splitInline } from "./ui-code.ts";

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

// --- Antworten als Markdown ---

/** Was in einem Knoten gerade gezeichnet ist, damit beim Schreiben nur Neues neu entsteht. */
const drawn = new WeakMap<Element, unknown[]>();

/**
 * Gleicht die Kinder eines Knotens mit einer Liste ab. Was gleich geblieben ist, bleibt stehen,
 * damit Auswahl und Kopieren-Knopf erhalten bleiben.
 */
function sync<T>(
  root: Element,
  items: T[],
  build: (item: T) => HTMLElement,
  fill: (node: HTMLElement, item: T) => void,
  fits: (old: T, item: T) => boolean = () => true,
) {
  const before = (drawn.get(root) ?? []) as T[];
  items.forEach((item, index) => {
    const old = before[index];
    if (old && JSON.stringify(old) === JSON.stringify(item)) return;
    let node = root.children[index] as HTMLElement | undefined;
    if (!node || !old || !fits(old, item)) {
      const fresh = build(item);
      if (node) node.replaceWith(fresh);
      else root.append(fresh);
      node = fresh;
    }
    fill(node, item);
  });
  while (root.children.length > items.length) root.lastElementChild!.remove();
  drawn.set(root, items);
}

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

/** Der Rahmen scrollt seitlich. Mit dem Fokus darauf geht das auch mit den Pfeiltasten. */
function tableFrame(): HTMLElement {
  const frame = make("div", "table-frame");
  frame.tabIndex = 0;
  frame.setAttribute("role", "group");
  frame.setAttribute("aria-label", "Tabelle");
  const table = make("table");
  table.append(make("thead"), make("tbody"));
  frame.append(table);
  return frame;
}

/** Ein Link würde die App von ihrer Seite wegführen, deshalb öffnet ihn der Browser des Systems. */
function link(url: string, parts: Inline[]): HTMLElement {
  const node = make("a", "link");
  node.href = url;
  node.title = url;
  node.append(...inlineNodes(parts));
  const follow = (event: MouseEvent) => {
    event.preventDefault();
    // Die rechte Maustaste meldet sich ebenfalls als auxclick.
    if (event.button < 2) openUrl(url).catch((err) => console.error(err));
  };
  node.addEventListener("click", follow);
  node.addEventListener("auxclick", follow);
  return node;
}

function inlineNodes(parts: Inline[]): (Node | string)[] {
  return parts.map((part) => {
    if (part.kind === "text") return part.text;
    if (part.kind === "code") return make("code", "", part.text);
    if (part.kind === "link") return link(part.url, part.parts);
    const node = make(part.kind);
    node.append(...inlineNodes(part.parts));
    return node;
  });
}

const fillInline = (node: HTMLElement, text: string) => node.replaceChildren(...inlineNodes(splitInline(text)));

/** Überschriften im Chat bleiben unter denen der App, deshalb beginnen sie bei h3. */
const headingTag = (level: number) => `h${Math.min(level + 2, 6)}` as "h3" | "h4" | "h5" | "h6";

function buildBlock(block: Block): HTMLElement {
  switch (block.kind) {
    case "text":
      return make("div", "text");
    case "code":
      return codeBlock();
    case "heading":
      return make(headingTag(block.level));
    case "list":
      return make(block.ordered ? "ol" : "ul");
    case "quote":
      return make("blockquote");
    case "rule":
      return make("hr");
    case "table":
      return tableFrame();
  }
}

/** Ob ein gezeichneter Block weiterverwendet werden kann, wenn sich nur sein Inhalt ändert. */
function sameShape(old: Block, block: Block): boolean {
  if (old.kind === "heading" && block.kind === "heading") return old.level === block.level;
  if (old.kind === "list" && block.kind === "list") return old.ordered === block.ordered;
  return old.kind === block.kind;
}

function fillBlock(node: HTMLElement, block: Block) {
  switch (block.kind) {
    case "text":
    case "heading":
      fillInline(node, block.text);
      break;
    case "code":
      node.querySelector(".code-language")!.textContent = block.language || "Code";
      node.querySelector("code")!.textContent = block.text;
      break;
    case "list":
      if (node instanceof HTMLOListElement) {
        node.start = block.start;
        // Lange Nummern brauchen mehr Platz am Rand.
        node.style.setProperty("--digits", String(String(block.start + block.items.length - 1).length));
      }
      sync(node, block.items, () => make("li"), renderBlocks);
      break;
    case "quote":
      renderBlocks(node, block.blocks);
      break;
    case "table": {
      const fillRow = (row: HTMLElement, cells: string[]) =>
        row.replaceChildren(
          ...cells.map((text, index) => {
            const cell = make(row.parentElement!.tagName === "THEAD" ? "th" : "td");
            cell.style.textAlign = block.align[index];
            fillInline(cell, text);
            return cell;
          }),
        );
      // Beim Schreiben kann ein letzter Doppelpunkt die Ausrichtung noch ändern.
      const head = node.querySelector("thead")!;
      sync(head, [block.head], () => make("tr"), fillRow);
      block.align.forEach((align, i) => {
        const cell = head.rows[0].cells[i];
        if (cell.style.textAlign !== align) cell.style.textAlign = align;
      });
      sync(node.querySelector("tbody")!, block.rows, () => make("tr"), fillRow);
      break;
    }
  }
}

function renderBlocks(root: HTMLElement, blocks: Block[]) {
  sync(root, blocks, buildBlock, fillBlock, sameShape);
}

/** Zeichnet eine Antwort. Fertige Blöcke bleiben stehen, auch die in Listen und Zitaten. */
function renderAnswer(root: HTMLElement, text: string) {
  renderBlocks(root, splitBlocks(text));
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
  const list = node.querySelector("ul") ?? make("ul");
  sync(list, plan.tasks.map(task => ({ ...task })), () => {
    const item = make("li");
    const details = make("details");
    details.append(make("summary"), make("p", "message"));
    item.append(details);
    return item;
  }, (item, task) => {
    item.querySelector("summary")!.replaceChildren(make("strong", "", agentName(task.agent)), ` ${task.title}`);
    updateText(item.querySelector("p")!, task.instructions);
  });
  const head = make("div", "plan-head");
  head.append(make("strong", "", "Plan"), make("span", "status", PLAN_STATUS[plan.status]));
  head.firstElementChild!.textContent = `Plan · ${plan.tasks.length} ${plan.tasks.length === 1 ? "Aufgabe" : "Aufgaben"}`;
  if (!list.parentNode) node.replaceChildren(head, list);
  else {
    node.firstElementChild!.replaceWith(head);
    while (list.nextSibling) list.nextSibling.remove();
  }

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

function updateText(node: Element, value: string) {
  if (node.textContent !== value) node.textContent = value;
}

function agentHead(root: HTMLElement, chat: Chat, agent: string) {
  let head = root.querySelector<HTMLElement>(".agent-head");
  if (!head) {
    head = make("span", "agent-head");
    head.append(make("span", "agent-label"), make("span", "agent-model"));
    root.prepend(head);
  }
  updateText(head.children[0], agentName(agent));
  const model = chat.agents.find(item => item.id === agent)?.model.name;
  updateText(head.children[1], model ? "Aktuell: " + model : "");
}

const toolStates = new Map([
  ["running", "Läuft"], ["completed", "Abgeschlossen"], ["failed", "Fehler"],
  ["stopped", "Gestoppt"], ["pending", "Wartet"],
]);

function activity(node: HTMLElement, chat: Chat, entry: Extract<Entry, { kind: "tools" }>) {
  node.className = "tool agent-activity";
  let details = node.querySelector("details");
  if (!details) {
    details = make("details");
    const summary = make("summary");
    summary.append(make("span", "activity-title"), make("span", "agent-status"));
    details.append(summary, make("ol"));
    node.replaceChildren(details);
  }
  const summary = details.querySelector("summary")!;
  agentHead(summary, chat, entry.agent);
  const list = details.querySelector("ol")!;
  const counts = new Map<string, number>();
  const names = new Set<string>();
  entry.calls.forEach(({ name, status }, i) => {
    counts.set(status, (counts.get(status) ?? 0) + 1);
    names.add(name);
    let row = list.children.item(i);
    if (!row) {
      row = make("li");
      row.append(make("code"), make("span", "agent-status"));
      list.append(row);
    }
    updateText(row.children[0], name);
    row.children[1].setAttribute("data-state", status);
    updateText(row.children[1], toolStates.get(status) ?? status);
  });
  while (list.children.length > entry.calls.length) list.lastElementChild!.remove();
  const state = ["running", "failed", "pending", "stopped"].find(key => counts.has(key))
    ?? (counts.size === 1 && counts.has("completed") ? "completed" : "idle");
  node.dataset.status = state === "running" ? "running" : "idle";
  const badge = summary.querySelector<HTMLElement>(".agent-status")!;
  badge.dataset.state = state;
  updateText(badge, [...counts].map(([key, n]) =>
    (counts.size > 1 ? n + " × " : "") + (toolStates.get(key) ?? key)).join(" · "));
  const preview = [...names].slice(0, 2).join(", ") + (names.size > 2 ? " …" : "");
  updateText(summary.querySelector(".activity-title")!, entry.calls.length === 1 ? preview : `${entry.calls.length} Aufrufe · ${preview}`);
}

export function renderEntry(node: HTMLElement, chat: Chat, entry: Entry, actions: EntryActions) {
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
      if (!node.firstChild) node.append(make("div", "answer"));
      agentHead(node, chat, entry.agent);
      renderAnswer(node.querySelector<HTMLElement>(".answer")!, text);
      break;
    }
    case "tools":
      activity(node, chat, entry);
      break;
    case "note":
      node.className = entry.error ? "note error agent-note" : "note agent-note";
      if (entry.text.length > 360 || entry.text.split("\n").length > 5) {
        const details = node.querySelector("details") ?? make("details");
        if (!details.firstChild) {
          details.append(make("summary"), make("div"));
          node.replaceChildren(details);
        }
        updateText(details.children[0], (entry.error ? "Fehler · " : "Hinweis · ") + entry.text.trim().slice(0, 96) + " …");
        updateText(details.children[1], entry.text);
      } else {
        updateText(node, entry.text);
      }
      break;
    case "plan":
      renderPlan(node, entry, actions);
      break;
  }
}
