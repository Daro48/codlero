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
