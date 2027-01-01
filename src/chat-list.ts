import { chatLabel, cleanTitle, filterChats, groupChats, timeLabel } from "./chat-groups.ts";
import type { ChatSummary } from "./types.ts";
import { button, make } from "./view.ts";

const MAX_TITLE = 120;
/** So oft wird geprüft, ob ein neuer Tag begonnen hat und die Gruppen nicht mehr stimmen. */
const DAY_CHECK = 60_000;

export type ChatState = {
  /** Der Chat im aktiven Bereich. */
  active: boolean;
  /** In irgendeinem Bereich zu sehen. */
  visible: boolean;
  /** Was seine Agenten gerade tun, leer ohne laufenden Auftrag. */
  work: string;
};

export type ChatListContext = {
  chats: () => ChatSummary[];
  state: (id: string) => ChatState;
  /** Warum daneben kein Chat mehr passt, leer solange Platz ist. */
  full: () => string;
  open: (id: string, beside: boolean) => void;
  remove: (id: string) => void;
  rename: (id: string, title: string) => void;
};

type Row = ReturnType<typeof createRow>;

function createRow(id: string, { open, remove }: ChatListContext) {
  const item = make("li", "chat-item");
  item.dataset.id = id;

  const title = make("span", "chat-title");
  const place = make("span", "chat-place");
  const time = make("time", "chat-time");
  const meta = make("span", "hint chat-meta");
  meta.append(place, time);
  const openButton = button("", "chat-open", () => {});
  openButton.append(title, meta);
  openButton.addEventListener("click", (event) => open(id, event.ctrlKey));

  const beside = button("◫", "chat-beside", () => open(id, true));
  const removeButton = button("×", "chat-delete", () => {
    if (removeButton.dataset.confirm) return remove(id);
    removeButton.dataset.confirm = "1";
    nameRemove();
  });
  removeButton.addEventListener("blur", () => {
    delete removeButton.dataset.confirm;
    nameRemove();
  });

  /** Der Knopf fragt vor dem Löschen nach, bis er den Fokus verliert. */
  function nameRemove() {
    const sure = Boolean(removeButton.dataset.confirm);
    removeButton.textContent = sure ? "Löschen?" : "×";
    removeButton.setAttribute("aria-label", `Chat „${title.textContent}“ ${sure ? "wirklich löschen?" : "löschen"}`);
  }

  const actions = make("span", "chat-actions");
  actions.append(beside, removeButton);
  item.append(openButton, actions);

  function update(chat: ChatSummary, { active, visible, work }: ChatState, full: string, now: number) {
    item.classList.toggle("active", active);
    item.classList.toggle("visible", visible);
    item.classList.toggle("busy", Boolean(work));
    title.textContent = chat.title;
    place.textContent = [work, chat.projectName].filter(Boolean).join(" · ");
    time.textContent = timeLabel(chat.updatedAt, now);
    // Der Zustand der Agenten ist wichtiger und braucht den Platz.
    time.hidden = Boolean(work);
    const details = chatLabel(chat, work, visible && !active, time.textContent);
    openButton.setAttribute("aria-label", details);
    openButton.setAttribute("aria-keyshortcuts", "F2");
    openButton.title = `${details}\nUmbenennen mit Doppelklick oder F2`;
    if (active) openButton.setAttribute("aria-current", "true");
    else openButton.removeAttribute("aria-current");

    beside.title = full || "Daneben öffnen (Strg+Klick)";
    beside.setAttribute("aria-label", `Chat „${chat.title}“ daneben öffnen`);
    beside.hidden = visible;
    beside.disabled = Boolean(full);

    removeButton.title = work ? "Solange Agenten arbeiten, lässt sich der Chat nicht löschen" : "Chat löschen";
    removeButton.disabled = Boolean(work);
    nameRemove();
  }

  return { item, title, openButton, update };
}

/** Die Chatliste mit Suchfeld, Gruppen und Umbenennen. Gezeichnet wird erst mit `draw`. */
export function createChatList(list: HTMLElement, context: ChatListContext) {
  const search = make("input", "chat-search");
  search.type = "search";
  search.placeholder = "Suchen (Strg+K)";
  search.autocomplete = "off";
  search.spellcheck = false;
  search.setAttribute("aria-label", "Chats durchsuchen");
  search.setAttribute("aria-keyshortcuts", "Control+K");
  const none = make("p", "hint chat-none");
  none.setAttribute("role", "status");
  list.before(search, none);

  // Zeilen und Überschriften bleiben beim Neuzeichnen stehen. So gehen weder Klicks noch Fokus verloren.
  const rows = new Map<string, Row>();
  const headings = new Map<string, HTMLElement>();
  let renaming = false;
  let drawnDay = "";

  function headingFor(label: string): HTMLElement {
    let heading = headings.get(label);
    if (!heading) {
      heading = make("li", "chat-group");
      heading.append(make("h2", "", label));
      headings.set(label, heading);
    }
    return heading;
  }

  function rowFor(id: string): Row {
    let row = rows.get(id);
    if (!row) {
      row = createRow(id, context);
      rows.set(id, row);
    }
    return row;
  }

  /** Bringt die Liste auf den neuen Stand und versetzt dabei nur, was nicht schon richtig steht. */
  function arrange(wanted: HTMLElement[]) {
    const focused = list.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
    const keep = new Set<Element>(wanted);
    for (const node of [...list.children]) if (!keep.has(node)) node.remove();
    let next = list.firstElementChild;
    for (const node of wanted) {
      if (node === next) next = next.nextElementSibling;
      else list.insertBefore(node, next);
    }
    // Wer im DOM versetzt wird, verliert den Fokus.
    if (focused?.isConnected && focused !== document.activeElement) focused.focus({ preventScroll: true });
  }

  function draw() {
    // Ein offenes Eingabefeld verlöre sonst Text und Fokus. Nach dem Umbenennen wird neu gezeichnet.
    if (renaming) return;
    const now = Date.now();
    const full = context.full();
    const chats = context.chats();
    const found = filterChats(chats, search.value);
    drawnDay = new Date(now).toDateString();

    const known = new Set(chats.map(({ id }) => id));
    for (const id of [...rows.keys()]) if (!known.has(id)) rows.delete(id);

    const wanted: HTMLElement[] = [];
    for (const group of groupChats(found, now)) {
      wanted.push(headingFor(group.label));
      for (const chat of group.chats) {
        const row = rowFor(chat.id);
        row.update(chat, context.state(chat.id), full, now);
        wanted.push(row.item);
      }
    }
    arrange(wanted);
    none.textContent = chats.length > 0 && found.length === 0 ? `Kein Chat passt zu „${search.value.trim()}“.` : "";
  }

  /** Macht aus dem Titel ein Eingabefeld. Enter und Verlassen speichern, Escape verwirft. */
  function startRename(id: string) {
    const row = rows.get(id);
    if (renaming || !row?.item.isConnected) return;
    renaming = true;
    const old = row.title.textContent ?? "";
    const input = make("input", "chat-rename");
    input.value = old;
    input.maxLength = MAX_TITLE;
    input.autocomplete = "off";
    input.spellcheck = false;
    input.setAttribute("aria-label", `Neuer Titel für „${old}“`);

    function finish(save: boolean, refocus: boolean) {
      // Das Entfernen des Feldes löst selbst noch einmal blur aus.
      if (!renaming) return;
      renaming = false;
      const title = cleanTitle(input.value, old);
      input.remove();
      row!.item.classList.remove("renaming");
      if (save && title !== old) context.rename(id, title);
      draw();
      if (!refocus) return;
      // Passt der neue Titel nicht mehr zur Suche, ist die Zeile weg.
      if (row!.item.isConnected) row!.openButton.focus({ preventScroll: true });
      else search.focus();
    }

    input.addEventListener("blur", () => finish(true, false));
    input.addEventListener("keydown", (event) => {
      if (event.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
      event.preventDefault();
      finish(event.key === "Enter", true);
    });
    row.item.classList.add("renaming");
    row.item.append(input);
    input.focus();
    input.select();
  }

  const idOf = (target: EventTarget | null) => (target as Element).closest<HTMLElement>(".chat-item")?.dataset.id;

  list.addEventListener("dblclick", (event) => {
    const id = idOf(event.target);
    if (id && !event.ctrlKey && (event.target as Element).closest(".chat-title")) startRename(id);
  });
  list.addEventListener("keydown", (event) => {
    const id = idOf(event.target);
    if (event.key !== "F2" || !id || event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return;
    event.preventDefault();
    startRename(id);
  });

  search.addEventListener("input", draw);
  search.addEventListener("keydown", (event) => {
    // Ist nichts zu leeren, behält Escape seine übrige Wirkung.
    if (event.key !== "Escape" || event.isComposing || !search.value) return;
    event.preventDefault();
    search.value = "";
    draw();
  });

  window.setInterval(() => {
    if (drawnDay && drawnDay !== new Date().toDateString()) draw();
  }, DAY_CHECK);

  function focusSearch() {
    search.focus();
    search.select();
  }

  return { draw, focusSearch };
}
