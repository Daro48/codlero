/// <reference types="vite/client" />
import { invoke } from "@tauri-apps/api/core";
import "./approvals.css";
import {
  type Answer,
  type ApprovalRequest,
  type Description,
  type Detail,
  announcement,
  changeLabel,
  chatOf,
  countChanges,
  describeRequest,
  fileOf,
  isRisky,
  rejection,
} from "./approvals-text.ts";
import { button, make } from "./view.ts";

export type { ApprovalRequest } from "./approvals-text.ts";

type Item = {
  agent: string;
  requestId: string;
  node: HTMLElement;
  /** „Erlauben“ steht vorn, daran erkennt allowAll, ob schon eine Antwort unterwegs ist. */
  buttons: HTMLButtonElement[];
  /** Das Eingabefeld für den Grund einer Ablehnung. */
  field: HTMLInputElement;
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

/**
 * Verschluckt die Wiederholungen einer gehaltenen Entertaste bis zum nächsten echten Tastendruck. Nach
 * der letzten Antwort liegt der Fokus im Nachrichtenfeld, dort würden sie sonst den Chat senden.
 */
function stopHeldEnter(event: KeyboardEvent) {
  if (event.key === "Enter" && event.repeat) {
    event.preventDefault();
    event.stopPropagation();
  } else {
    window.removeEventListener("keydown", stopHeldEnter, true);
  }
}

function renderLine(label: string, ...value: (Node | string)[]): HTMLElement {
  const node = make("p", "approval-line");
  const text = make("span", "approval-value");
  text.append(...value);
  node.append(make("span", "approval-name", `${label}: `), text);
  return node;
}

function renderDetail(detail: Detail): HTMLElement {
  if (detail.type === "line") return renderLine(detail.label, detail.text);
  const node = make("pre", "approval-code");
  // Ohne Fokus ließe sich das Feld mit der Tastatur nicht scrollen.
  node.tabIndex = 0;
  node.setAttribute("role", "region");
  node.setAttribute("aria-label", detail.label);
  if (detail.type === "code") node.textContent = detail.text;
  else {
    const changes: HTMLElement[] = [];
    let inChange = false;
    for (const { kind, text } of detail.lines) {
      const row = make("span", `approval-${kind}`, text + "\n");
      node.append(row);
      const changed = kind === "added" || kind === "removed";
      if (changed && !inChange) changes.push(row);
      inChange = changed;
    }
    if (changes.length > 1) {
      const frame = make("div", "approval-diff");
      const nav = make("div", "approval-nav");
      const position = make("span", "", changes.length + " Änderungsblöcke");
      position.setAttribute("role", "status");
      let index = -1;
      const jump = (step: number) => {
        index = index < 0 && step < 0 ? changes.length - 1 : (index + step + changes.length) % changes.length;
        node.scrollTop = changes[index].offsetTop;
        position.textContent = `Block ${index + 1} von ${changes.length}`;
      };
      nav.append(position, button("Zurück", "quiet", () => jump(-1)), button("Weiter", "quiet", () => jump(1)));
      frame.append(nav, node);
      return frame;
    }
  }
  return node;
}

function renderDetails(request: ApprovalRequest, details: Detail[]): HTMLElement[] {
  const file = fileOf(request);
  return details.map((detail, index) =>
    // Der Pfad steht immer in der ersten Zeile. Fehlt etwas, steht dort stattdessen JSON.
    file && index === 0 && detail.type === "line"
      ? renderLine(detail.label, file.folder, make("strong", "approval-file", file.name))
      : renderDetail(detail),
  );
}

/** Der Umfang einer Änderung, etwa „+12 −3“. */
function renderCount({ details, truncated }: Description): HTMLElement | null {
  const diff = details.find((detail) => detail.type === "diff");
  if (!diff) return null;
  const count = countChanges(diff.lines);
  const node = make("span", "approval-size", truncated ? "mindestens " : "");
  node.append(make("span", "approval-plus", `+${count.added}`), " ", make("span", "approval-minus", `−${count.removed}`));
  node.setAttribute("role", "img");
  node.setAttribute("aria-label", changeLabel(count, truncated));
  node.title = changeLabel(count, truncated);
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

  function lock(item: Item, locked: boolean) {
    for (const node of item.buttons) node.disabled = locked;
    // Nicht disabled: Ohne Fokus im Feld würde ein weiteres Enter den Chat senden.
    item.field.readOnly = locked;
  }

  async function send(item: Item, answer: Answer) {
    const { agent, requestId } = item;
    const chatId = chatOf(agent);
    item.error.hidden = true;
    lock(item, true);
    try {
      await invoke("answer_agent", { agent, requestId, answer });
      update(chatId, () => remove(item));
    } catch (err) {
      console.error(err);
      update(chatId, () => {
        item.automatic = false;
        item.error.textContent = `Die Antwort kam nicht an: ${err instanceof Error ? err.message : err}`;
        item.error.hidden = false;
        lock(item, false);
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

  function createItem(agent: string, requestId: string, request: ApprovalRequest, description: Description): Item {
    const label = context.agentLabel(agent);
    const risky = isRisky(request);
    const node = make("article", risky ? "approval-card approval-risky" : "approval-card");
    node.tabIndex = -1;
    node.setAttribute("aria-label", [label, risky ? "Riskant" : "", description.title].filter(Boolean).join(": "));

    const head = make("div", "approval-head");
    if (risky) head.append(make("span", "approval-risk", "Riskant"));
    head.append(make("strong", "", description.title));
    if (label) head.append(make("span", "approval-agent", label));
    const size = renderCount(description);
    if (size) head.append(size);
    node.append(head, ...renderDetails(request, description.details));
    if (description.truncated) {
      node.append(make("p", "approval-warning", "Gekürzt: Der Inhalt ist sehr lang, du siehst hier nur den Anfang."));
    }
    if (description.reason) node.append(renderLine("Grund", description.reason));

    const error = make("p", "approval-error");
    error.setAttribute("role", "alert");
    error.hidden = true;

    const choose = (choice: () => void) => () => {
      if (performance.now() < item.readyAt) return;
      item.focused = node.contains(document.activeElement);
      window.addEventListener("keydown", stopHeldEnter, true);
      choice();
    };

    const showForm = (open: boolean) => {
      form.hidden = !open;
      explain.setAttribute("aria-expanded", String(open));
      // Die Karten darüber verschieben sich, und ein Doppelklick soll das Feld nicht gleich wieder schließen.
      for (const other of waitingIn(chatOf(agent))) other.readyAt = performance.now() + GUARD;
      (open ? field : explain).focus();
    };
    /** Ein Grund, der sichtbar im Feld steht, geht mit, egal welcher Knopf ablehnt. */
    const refuse = choose(() => {
      if (!form.hidden) field.focus();
      void send(item, rejection(form.hidden ? "" : field.value));
    });

    const allow = button("Erlauben", "primary", choose(() => void send(item, { decision: "allow" })));
    const reject = button("Ablehnen", "", refuse);
    const explain = button("Mit Grund ablehnen", "quiet approval-explain", choose(() => showForm(form.hidden === true)));
    explain.setAttribute("aria-expanded", "false");
    const all = button("Alles für diesen Auftrag erlauben", "quiet approval-all", choose(() => allowAll(chatOf(agent))));
    all.title = "Bis der Auftrag endet, fragt in diesem Chat kein Agent mehr nach. Auch die wartenden Anfragen werden erlaubt.";

    const field = make("input");
    field.type = "text";
    field.autocomplete = "off";
    const fieldLabel = make("label", "", "Grund für die Ablehnung (optional)");
    fieldLabel.append(field);
    const submit = button("Ablehnung senden", "", refuse);
    const form = make("div", "approval-form");
    form.hidden = true;
    form.append(fieldLabel, submit);
    field.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      if (!event.repeat && !field.readOnly) refuse();
    });
    form.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || event.isComposing) return;
      // Sonst schließt main.ts mit derselben Taste noch einen anderen Bereich.
      event.preventDefault();
      event.stopPropagation();
      if (!field.readOnly) showForm(false);
    });

    const choices = make("div", "approval-choices");
    choices.append(allow, reject, explain);
    const row = make("div", "approval-actions");
    row.append(choices, all);
    // Das Feld steht über den Knöpfen, damit sie beim Aufklappen an ihrer Stelle bleiben.
    if (label) {
      const owner = make("div", "approval-owner", label + " · " + description.title);
      const file = fileOf(request);
      if (file) owner.append(" · ", make("strong", "", file.name));
      node.append(owner);
    }
    node.append(form, error, row);

    const item: Item = {
      agent,
      requestId,
      node,
      buttons: [allow, reject, all, explain, submit],
      field,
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
      const item = createItem(agent, requestId, request, description);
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
