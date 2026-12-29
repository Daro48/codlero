/// <reference types="vite/client" />
import { invoke } from "@tauri-apps/api/core";
import "./approvals.css";
import { type ApprovalRequest, type Description, type Detail, announcement, chatOf, describeRequest } from "./approvals-text.ts";
import { button, make } from "./view.ts";

export type { ApprovalRequest } from "./approvals-text.ts";

type Answer = { decision: "allow" } | { decision: "reject"; reason?: string };

type Item = {
  agent: string;
  requestId: string;
  node: HTMLElement;
  buttons: HTMLButtonElement[];
  error: HTMLElement;
  /** Wird gerade von selbst erlaubt und erscheint nur, falls das nicht klappt. */
  automatic: boolean;
  /** Hatte beim Antworten den Fokus. Gesperrte Knöpfe verlieren ihn, bevor die Karte verschwindet. */
  focused: boolean;
  /** Bis dahin gelten keine Klicks, weil die Karte gerade erst an diese Stelle kam. */
  readyAt: number;
};

/** Die Anzeige in einem Chatbereich. */
type View = {
  root: HTMLElement;
  count: HTMLElement;
  list: HTMLElement;
  live: HTMLElement;
  message: HTMLElement;
  chatId: () => string;
};

/** So lange zählt ein Klick nicht, der vielleicht noch dem galt, was vorher unter der Maus lag. */
const GUARD = 500;

const keyOf = (agent: string, requestId: string) => `${agent}\n${requestId}`;

function renderDetail(detail: Detail): HTMLElement {
  if (detail.type === "line") {
    const node = make("p", "approval-line");
    node.append(make("span", "approval-name", `${detail.label}: `), make("span", "approval-value", detail.text));
    return node;
  }
  const node = make("pre", "approval-code");
  // Ohne Fokus ließe sich das Feld mit der Tastatur nicht scrollen.
  node.tabIndex = 0;
  node.setAttribute("role", "region");
  node.setAttribute("aria-label", detail.label);
  if (detail.type === "code") node.textContent = detail.text;
  else node.append(...detail.lines.map(({ kind, text }) => make("span", `approval-${kind}`, `${text}\n`)));
  return node;
}

/** Zeigt Anfragen der Agenten über dem Composer ihres Chats und schickt die Antworten zurück. */
export function createApprovals(context: { agentLabel: (agent: string) => string; changed: () => void }) {
  const views = new Set<View>();
  const items = new Map<string, Item>();
  /** Erledigte Anfragen, deren Karte noch zu sehen ist. */
  const leaving = new Set<Item>();
  /** Chats, in denen für den laufenden Auftrag alles erlaubt ist. */
  const allowed = new Set<string>();

  /** Zeigt in `root` die Anfragen des Chats, der dort offen ist. Der Rückgabewert beendet das wieder. */
  function attach(root: HTMLElement, message: HTMLElement, chatId: () => string): () => void {
    const count = make("p", "approval-count");
    const list = make("div", "approval-list");
    root.setAttribute("aria-label", "Anfragen der Agenten");
    root.append(count, list);
    // Steht außerhalb, denn was in einem versteckten Bereich steht, wird nicht vorgelesen.
    const live = make("div", "approval-live");
    live.setAttribute("role", "status");
    root.after(live);
    const view = { root, count, list, live, message, chatId };
    views.add(view);
    return () => void views.delete(view);
  }

  const waitingIn = (chatId: string) =>
    [...items.values()].filter((item) => !item.automatic && chatOf(item.agent) === chatId);
  const waiting = (chatId: string) => waitingIn(chatId).length > 0;

  /** Gleicht die Anzeige in allen Bereichen ab. */
  function refresh() {
    const all = [...items.values(), ...leaving];
    leaving.clear();
    for (const view of views) refreshView(view, all);
  }

  /**
   * Gleicht einen Bereich ab, ohne Bleibendes anzufassen. Neue Karten kommen oben dazu (siehe
   * approvals.css), darunter verschiebt sich dadurch nichts.
   */
  function refreshView({ root, count, list, live, message, chatId }: View, all: Item[]) {
    const shown = waitingIn(chatId());
    const nodes = shown.map(({ node }) => node);
    const now = performance.now();
    const gone = all.filter(({ node }) => node.parentNode === list && !nodes.includes(node));

    const active = document.activeElement;
    const lostFocus = gone.some(({ node, focused }) => node.contains(active) || (focused && active === document.body));
    for (const { node } of gone) node.remove();
    for (const item of shown) {
      const isNew = item.node.parentNode !== list;
      if (isNew) list.append(item.node);
      if (isNew || gone.length) item.readyAt = now + GUARD;
    }

    count.textContent =
      shown.length === 1 ? "Eine Anfrage wartet auf dich" : `${shown.length} Anfragen warten auf dich`;
    root.hidden = shown.length === 0;
    if (!shown.length) live.textContent = "";
    // Auf die Karte statt auf „Erlauben“, sonst erlaubt eine gehaltene Entertaste gleich das Nächste.
    if (lostFocus) (nodes[0] ?? message).focus();
  }

  /** Führt eine Änderung an den Anfragen eines Chats aus und meldet, wenn dort nun etwas oder nichts mehr wartet. */
  function update(chatId: string, change: () => void) {
    const before = waiting(chatId);
    change();
    refresh();
    if (waiting(chatId) !== before) context.changed();
  }

  function remove(item: Item) {
    if (items.delete(keyOf(item.agent, item.requestId))) leaving.add(item);
  }

  async function send(item: Item, answer: Answer) {
    const { agent, requestId } = item;
    const chatId = chatOf(agent);
    item.error.hidden = true;
    for (const node of item.buttons) node.disabled = true;
    try {
      await invoke("answer_agent", { agent, requestId, answer });
      update(chatId, () => remove(item));
    } catch (err) {
      console.error(err);
      update(chatId, () => {
        item.automatic = false;
        item.error.textContent = `Die Antwort kam nicht an: ${err instanceof Error ? err.message : err}`;
        item.error.hidden = false;
        for (const node of item.buttons) node.disabled = false;
      });
      if (item.focused && document.activeElement === document.body) item.node.focus();
      item.focused = false;
    }
  }

  function allowAll(chatId: string) {
    allowed.add(chatId);
    for (const item of waitingIn(chatId)) {
      if (!item.buttons[0].disabled) void send(item, { decision: "allow" });
    }
  }

  function createItem(agent: string, requestId: string, description: Description): Item {
    const label = context.agentLabel(agent);
    const node = make("article", "approval-card");
    node.tabIndex = -1;
    node.setAttribute("aria-label", [label, description.title].filter(Boolean).join(": "));

    const head = make("div", "approval-head");
    head.append(make("strong", "", description.title));
    if (label) head.append(make("span", "approval-agent", label));
    node.append(head, ...description.details.map(renderDetail));
    if (description.truncated) {
      node.append(make("p", "approval-warning", "Gekürzt: Der Inhalt ist sehr lang, du siehst hier nur den Anfang."));
    }
    if (description.reason) {
      const reason = make("p", "approval-line");
      reason.append(make("span", "approval-name", "Grund: "), make("span", "approval-value", description.reason));
      node.append(reason);
    }

    const error = make("p", "approval-error");
    error.setAttribute("role", "alert");
    error.hidden = true;

    const choose = (choice: () => void) => () => {
      if (performance.now() < item.readyAt) return;
      item.focused = node.contains(document.activeElement);
      choice();
    };
    const allow = button("Erlauben", "primary", choose(() => void send(item, { decision: "allow" })));
    const reject = button("Ablehnen", "", choose(() => void send(item, { decision: "reject" })));
    const all = button("Alles für diesen Auftrag erlauben", "quiet approval-all", choose(() => allowAll(chatOf(agent))));
    all.title = "Bis der Auftrag endet, fragt in diesem Chat kein Agent mehr nach. Auch die wartenden Anfragen werden erlaubt.";
    const row = make("div", "approval-actions");
    row.append(allow, reject, all);
    node.append(error, row);

    const item: Item = {
      agent,
      requestId,
      node,
      buttons: [allow, reject, all],
      error,
      automatic: false,
      focused: false,
      readyAt: 0,
    };
    return item;
  }

  return {
    attach,
    add(agent: string, requestId: string, request: ApprovalRequest) {
      const key = keyOf(agent, requestId);
      if (items.has(key)) return;
      const chatId = chatOf(agent);
      const description = describeRequest(request);
      const item = createItem(agent, requestId, description);
      if (allowed.has(chatId)) {
        item.automatic = true;
        items.set(key, item);
        void send(item, { decision: "allow" });
        return;
      }
      update(chatId, () => items.set(key, item));
      const view = [...views].find((other) => other.chatId() === chatId);
      if (!view) return;
      view.live.textContent = announcement(context.agentLabel(agent), description, waitingIn(chatId).length);
    },
    withdraw(agent: string, requestId: string) {
      const item = items.get(keyOf(agent, requestId));
      if (item) update(chatOf(agent), () => remove(item));
    },
    /** Am Ende eines Auftrags: Offenes entfällt, und der nächste Auftrag fragt wieder. */
    clear(chatId: string) {
      allowed.delete(chatId);
      update(chatId, () => {
        for (const item of [...items.values()]) if (chatOf(item.agent) === chatId) remove(item);
      });
    },
    waiting,
    refresh,
  };
}
