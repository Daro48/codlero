import { windowStorage as localStorage } from "./window-storage.ts";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  DEFAULT_MODEL,
  MAX_AGENTS,
  MAX_PANES,
  addAgent,
  addText,
  addTool,
  newChat,
  newId,
  repair,
  samePath,
  savedPanes,
  stopTools,
  titleFrom,
} from "./chat.ts";
import {
  agentName,
  askChats,
  askPrompt,
  leadMode,
  askAnswer,
  replacesPlan,
  describeOutcome,
  parsePlan,
  planningPrompt,
  requestText,
  roundReport,
  soloPrompt,
  startHint,
  workerPrompt,
} from "./plan.ts";
import type { AgentEvent, Chat, ChatSummary, Entry, ImageRef, Model, Outcome, PlanEntry } from "./types.ts";
import { createApprovals } from "./approvals.ts";
import { createChatList } from "./chat-list.ts";
import { integrateIde } from "./ide-integration.ts";
import { createGitPanel } from "./git-panel.ts";
import { askEditor } from "./ask-context.ts";
import { collectContext, sourcesFor, safeFile } from "./chat-context.ts";
import { diagnostics } from "./language-core.ts";
import { requestEditorAI, requestProjectContext } from "./ai-bridge.ts";
import { installEditorAI } from "./editor-ai.ts";
import { terminalContext } from "./context-sources.ts";
import { blockStrayDrops, forgetImages, imageGallery, putBackImages, saveImages } from "./images.ts";
import { takeProjectToOpen } from "./open-project.ts";
import { type Pane, createPane } from "./pane.ts";
import { createTerminalPanel } from "./terminal.ts";
import { setupSendKeys } from "./ui-keys.ts";
import { followPanel, setupSidebar } from "./ui-layout.ts";
import { accountStatus, codexResult, cursorStatus, projectInfo, setupSettings } from "./settings-ui.ts";
import { notify } from "./ui-notifications.ts";
import { createResizer } from "./ui-resize.ts";
import { type EntryActions, make, renderEntry } from "./view.ts";

type Project = { path: string; name: string; isEmpty: boolean };
type RepoState = { isRepo: boolean; changes: number };

/** Ein laufender Auftrag in einem Chat. */
type Run = {
  mode: "ask" | "solo" | "planning" | "team" | "merging";
  /** Namen der Agenten, auf deren Ende noch gewartet wird. */
  waiting: Set<string>;
  cancelled: boolean;
  controller?: AbortController;
  sessionId?: string;
  scope?: string;
  goal: string;
  /** Bilder, die zu einem Plan aus diesem Auftrag gehören. */
  images: ImageRef[];
  plan?: PlanEntry;
  finished: Set<string>;
  answers: Map<string, string>;
};

const KEY_PAGE = "https://cursor.com/dashboard/integrations";
const PROJECT_STORAGE = "codlero.project";
/** Der Chat im aktiven Bereich. */
const CHAT_STORAGE = "codlero.chat";
/** Die Chats aller Bereiche von links nach rechts. */
const PANES_STORAGE = "codlero.panes";
const SAVE_DELAY = 400;
const PANES_FULL = `Mehr als ${MAX_PANES} Chats passen nicht nebeneinander`;
const PARALLEL_NOTE = "Ein anderer Chat arbeitet gerade im selben Projekt. Die Agenten sprechen sich ab.";

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Element #${id} fehlt`);
  return found as T;
}

const sidebar = element("sidebar");
const sidebarButton = element<HTMLButtonElement>("sidebar-button");
const newChatButton = element<HTMLButtonElement>("new-chat");
const saveError = element("save-error");
const panesRoot = element("panes");
const splitButton = element<HTMLButtonElement>("split-button");
const projectButton = element<HTMLButtonElement>("project-button");
const projectLabel = element("project-name");
const terminalRoot = element("terminal-panel");
const filesRoot = element("files-panel");
const gitRoot = element("git-panel");
const terminalButton = element<HTMLButtonElement>("terminal-button");
const filesButton = element<HTMLButtonElement>("files-button");
const gitButton = element<HTMLButtonElement>("git-button");
const keyButton = element<HTMLButtonElement>("key-button");
const keyPanel = element<HTMLFormElement>("key-panel");
const keyInput = element<HTMLInputElement>("key-input");
const keySave = element<HTMLButtonElement>("key-save");
const keyDelete = element<HTMLButtonElement>("key-delete");
const keyStatus = element("key-status");

let summaries: ChatSummary[] = [];
const codex: Model = { id: "openai:codex", name: "ChatGPT (Codex)", params: [] };
const login = element<HTMLButtonElement>("codex-login");
const logout = element<HTMLButtonElement>("codex-logout");
const loginStatus = element<HTMLElement>("codex-status");
const showKeyPanel = setupSettings(keyPanel, keyButton);
accountStatus(keyStatus, "pending", "Schlüsselspeicher wird geprüft …");
let loginChat: Chat | undefined;
let models: Model[] = [DEFAULT_MODEL, codex];
let modelError = "";
const chats = new Map<string, Chat>();
const loading = new Map<string, Promise<Chat>>();
const runs = new Map<string, Run>();
const saveTimers = new Map<string, number>();
/** Getippte, noch nicht gesendete Texte der Chats, die gerade nicht offen sind. */
const drafts = new Map<string, string>();
/** Zählt mit, welcher Chat zuletzt geöffnet werden sollte. */
let opening = 0;

const approvals = createApprovals({
  agentLabel: (key) => agentName(agentOf(key)),
  changed: () => chatList.draw(),
});

/** Die Bereiche von links nach rechts. Einer ist aktiv, nach ihm richten sich Kopfzeile, Terminal, Dateien und Git. */
const initialChat = newChat();
const defaultTitle = initialChat.title;
const panes: Pane[] = [buildPane(initialChat)];
let active = panes[0];
panesRoot.append(active.root);

/** Der Bereich, in dem ein Chat gerade zu sehen ist. */
const paneOf = (chatId: string): Pane | undefined => panes.find(({ chat }) => chat.id === chatId);

const chatList = createChatList(element("chat-list"), {
  chats: () => summaries,
  state: (id) => ({
    active: id === active.chat.id,
    visible: Boolean(paneOf(id)),
    work: !runs.has(id) ? "" : approvals.waiting(id) ? "Wartet auf deine Erlaubnis" : "Arbeitet …",
  }),
  full: () => (panes.length < MAX_PANES ? "" : PANES_FULL),
  open: (id, beside) => void openChat(id, beside),
  remove: (id) => void deleteChat(id),
  rename: (id, title) => void renameChat(id, title),
});

// --- Speichern ---

async function saveNow(chat: Chat) {
  clearTimeout(saveTimers.get(chat.id));
  saveTimers.delete(chat.id);
  try {
    // Einmalige Freigaben dürfen nach einem Neustart nicht mehr gelten.
    const contextOptions = Object.fromEntries(Object.entries(chat.contextOptions ?? {})
      .map(([mode, keys]) => [mode, keys.filter(key => key !== "terminal")]));
    await invoke("save_chat", { chat: { ...chat, contextOptions } });
  } catch (err) {
    console.error(err);
    saveError.textContent = String(err);
  }
}

function scheduleSave(chat: Chat) {
  if (chat.entries.length === 0 || saveTimers.has(chat.id)) return;
  saveTimers.set(chat.id, window.setTimeout(() => void saveNow(chat), SAVE_DELAY));
}

/** Merkt sich, welche Chats nebeneinander offen sind. */
function storePanes() {
  localStorage.setItem(CHAT_STORAGE, active.chat.id);
  localStorage.setItem(PANES_STORAGE, JSON.stringify(panes.map(({ chat }) => chat.id)));
}

function touch(chat: Chat) {
  chat.updatedAt = Date.now();
  const { id, title, projectName, updatedAt } = chat;
  summaries = [{ id, title, projectName, updatedAt }, ...summaries.filter((other) => other.id !== id)];
  chatList.draw();
  renderPaneHeads();
  scheduleSave(chat);
}

// --- Anzeige ---

async function gitHint(chat: Chat): Promise<string> {
  try {
    const state = await invoke<RepoState>("repo_state", { projectPath: chat.projectPath });
    return startHint(state, projectIsBusy(chat));
  } catch (err) {
    return String(err);
  }
}

const actionsFor = (chat: Chat): EntryActions => ({
  images: imageGallery,
  start: (plan) => void startPlan(chat, plan),
  discard: (plan) => {
    if (askChats.has(chat.id)) return;
    plan.status = "discarded";
    update(chat, plan);
  },
  merge: (plan) => { if (!askChats.has(chat.id)) void mergeInterrupted(chat, plan); },
  gitHint: () => gitHint(chat),
});

const isAtBottom = (view: HTMLElement) => view.scrollHeight - view.scrollTop - view.clientHeight < 60;

/** Zeichnet einen Eintrag neu oder hängt ihn an, falls sein Chat gerade offen ist. */
function update(chat: Chat, entry: Entry) {
  scheduleSave(chat);
  const pane = paneOf(chat.id);
  if (!pane) return;
  const { view, nodes, welcome } = pane;
  const atBottom = isAtBottom(view);
  let node = nodes.get(entry);
  if (!node) {
    node = make("div");
    nodes.set(entry, node);
    view.append(node);
    welcome.hidden = true;
  }
  renderEntry(node, chat, entry, actionsFor(chat));
  if (atBottom) view.scrollTop = view.scrollHeight;
}

function add(chat: Chat, entry: Entry) {
  chat.entries.push(entry);
  update(chat, entry);
}

const note = (chat: Chat, text: string, error = false) => add(chat, { kind: "note", text, error });

/** Der geklickte Knopf ist nach dem Neuzeichnen weg, der Fokus bleibt so trotzdem in der Leiste. */
function focusAgents({ agentBar }: Pane) {
  [...agentBar.querySelectorAll<HTMLElement>("select, .plus:enabled")].at(-1)?.focus();
}

function renderAgents(pane: Pane) {
  const { chat, agentBar } = pane;
  const busy = runs.has(chat.id);
  const chips = chat.agents.map((agent) => {
    const chip = make("div", "agent-chip");
    const select = make("select");
    select.title = `Modell für ${agentName(agent.id)}`;
    const options = models.some(({ id }) => id === agent.model.id) ? models : [agent.model, ...models];
    select.append(...options.map(({ id, name }) => new Option(name, id, false, id === agent.model.id)));
    select.disabled = busy;
    select.addEventListener("change", () => {
      agent.model = options.find(({ id }) => id === select.value) ?? agent.model;
      scheduleSave(chat);
    });
    chip.append(make("span", "", agentName(agent.id)), select);

    if (chat.agents.length > 1) {
      const remove = make("button", "quiet", "×");
      remove.type = "button";
      remove.title = `${agentName(agent.id)} entfernen`;
      remove.disabled = busy;
      remove.addEventListener("click", () => {
        chat.agents = chat.agents.filter((other) => other !== agent);
        scheduleSave(chat);
        renderAgents(pane);
        focusAgents(pane);
      });
      chip.append(remove);
    }
    return chip;
  });

  const plus = make("button", "plus", "+");
  plus.type = "button";
  plus.title = chat.agents.length < MAX_AGENTS ? "Agent hinzufügen" : `Mehr als ${MAX_AGENTS} Agenten gehen nicht`;
  plus.setAttribute("aria-label", "Agent hinzufügen");
  plus.disabled = busy || chat.agents.length >= MAX_AGENTS;
  plus.addEventListener("click", () => {
    chat.agents = addAgent(chat.agents);
    scheduleSave(chat);
    renderAgents(pane);
    focusAgents(pane);
  });
  agentBar.replaceChildren(...chips, plus);

  if (modelError && chat.agents.some(a => a.model.id !== codex.id)) {
    const retry = make("button", "link", "Modelle neu laden");
    retry.type = "button";
    retry.addEventListener("click", () => void loadModels());
    agentBar.append(make("span", "hint error", modelError), retry);
  } else if (chat.agents.length > 1) {
    agentBar.append(make("span", "hint", `${agentName(chat.agents[0].id)} koordiniert und arbeitet mit.`));
  }
}

/** Welcher Agent eines Chats hinter dem Namen steckt, den das Backend benutzt. */
function agentOf(key: string): string {
  const [chatId, , worker] = key.split(":");
  return worker ?? chats.get(chatId)?.agents[0].id ?? "a1";
}

const gitPanel = createGitPanel(gitRoot, {
  projectPath: () => active.chat.projectPath,
  projectBusy: () => runs.has(active.chat.id) || projectIsBusy(active.chat),
});
const terminalPanel = createTerminalPanel(terminalRoot, { projectPath: () => active.chat.projectPath });
const askTerminal = terminalContext?.createTerminalBridge(window, () => active,
  id => !runs.has(id), id => askChats.add(id), id => askChats.has(id));
const ide = integrateIde({ projectPath: () => active.chat.projectPath }, () => {
  if (!gitRoot.hidden) gitPanel.toggle();
}, () => terminalPanel.toggle());
const filesPanel = ide.files;

/** Dateien und Git teilen sich den Platz rechts, deshalb ist immer nur eins davon offen. */
function toggleFiles() {
  if (filesRoot.hidden && !gitRoot.hidden) gitPanel.toggle();
  filesPanel.toggle();
}

function toggleGit() {
  if (gitRoot.hidden && !filesRoot.hidden) filesPanel.toggle();
  gitPanel.toggle();
}

/** Zeichnet, was von den Aufträgen aller Chats abhängt und nicht nur vom offenen. */
function renderShared() {
  void gitPanel.refresh();
  filesPanel.refresh();
  keySave.disabled = keyDelete.disabled = runs.size > 0;
  chatList.draw();
  renderPaneHeads();
  for (const { chat, view } of panes) {
    for (const hint of view.querySelectorAll(".git-hint")) {
      void gitHint(chat).then((text) => (hint.textContent = text));
    }
  }
}

/** Nach einer Änderung am Auftrag eines Chats. Die Bedienung der anderen Bereiche bleibt unberührt. */
function renderRun(chat: Chat) {
  const pane = paneOf(chat.id);
  if (pane) renderControls(pane);
  else renderShared();
}

/** Titel und Zustand über jedem Bereich. Bei nur einem Bereich blendet das CSS sie aus. */
function renderPaneHeads() {
  for (const pane of panes) {
    const { chat, root, head, title } = pane;
    root.classList.toggle("pane-active", pane === active);
    root.setAttribute("aria-label", `Chat „${chat.title}“`);
    head.classList.toggle("busy", runs.has(chat.id));
    title.textContent = chat.title;
    title.title = [chat.title, chat.projectPath].filter(Boolean).join("\n");
  }
}

/** Zeichnet, was sich nach dem aktiven Bereich richtet. */
function renderActive() {
  const { chat } = active;
  const busy = runs.has(chat.id);
  askTerminal?.refresh();
  if (editorChat !== chat || editorRoot !== chat.projectPath) {
    editorRequests.abort();
    editorRequests = new AbortController();
    editorChat = chat;
    editorRoot = chat.projectPath;
  }
  terminalPanel.refresh();
  ide.refresh();
  projectButton.disabled = busy;
  projectInfo(projectButton, projectLabel, chat.projectName, chat.projectPath, busy);
  splitButton.disabled = panes.length >= MAX_PANES;
  splitButton.title = splitButton.disabled ? PANES_FULL : "Neuen Chat daneben öffnen";
  storePanes();
  renderShared();
}

/** Zeichnet die Bedienung eines Bereichs und alles, was davon abhängt. */
function renderControls(pane: Pane) {
  const { chat, sendButton, cancelButton } = pane;
  const run = runs.get(chat.id);
  pane.renderAsk(Boolean(run));
  sendButton.hidden = Boolean(run);
  cancelButton.hidden = !run;
  cancelButton.disabled = !run || run.cancelled || run.mode === "merging";
  pane.projectButton.hidden = Boolean(chat.projectPath);
  pane.projectHint.textContent = chat.projectPath
    ? `„${chat.projectName}“ ist ausgewählt.`
    : "In diesem Ordner arbeiten die Agenten. Er darf auch leer sein.";
  pane.projectStep.classList.toggle("done", Boolean(chat.projectPath));
  renderAgents(pane);
  if (pane === active) renderActive();
  else renderShared();
}

/** Hebt den Text eines Bereichs auf, bevor dort ein anderer Chat erscheint oder der Bereich verschwindet. */
function keepDraft({ chat, message, images }: Pane) {
  const { id, title, projectName, updatedAt, entries } = chat;
  // Ein gerade gelöschter Chat braucht nichts mehr.
  if (!chats.has(id)) return;
  if (message.value) drafts.set(id, message.value);
  if (entries.length > 0 || runs.has(id)) return;
  // Ohne Nachricht ist der Chat nicht gespeichert. Über die Liste kommt man trotzdem zum Entwurf zurück.
  const others = summaries.filter((other) => other.id !== id);
  const started = Boolean(message.value.trim()) || images.hasImages();
  summaries = started ? [{ id, title, projectName, updatedAt }, ...others] : others;
}

/** Zeigt einen Chat in einem Bereich an Stelle des bisherigen. */
function showChat(chat: Chat, pane = active) {
  opening++;
  keepDraft(pane);
  pane.chat = chat;
  fillPane(pane);
}

/** Zeichnet einen Bereich für seinen Chat ganz neu. */
function fillPane(pane: Pane) {
  const { chat, view, welcome, message } = pane;
  pane.nodes = new Map();
  view.replaceChildren(welcome);
  welcome.hidden = chat.entries.length > 0;
  const actions = actionsFor(chat);
  for (const entry of chat.entries) {
    const node = make("div");
    pane.nodes.set(entry, node);
    renderEntry(node, chat, entry, actions);
    view.append(node);
  }
  chats.set(chat.id, chat);
  pane.images.refresh();
  approvals.refresh();
  message.value = drafts.get(chat.id) ?? "";
  drafts.delete(chat.id);
  renderControls(pane);
  view.scrollTop = view.scrollHeight;
}

/** Legt einen Text nach einem Fehler in seinen Chat zurück, vor das, was dort inzwischen getippt ist. */
function putBackText(chat: Chat, text: string) {
  const join = (typed = "") => [text, typed].filter(Boolean).join("\n\n");
  const message = paneOf(chat.id)?.message;
  if (message) message.value = join(message.value);
  else drafts.set(chat.id, join(drafts.get(chat.id)));
}

// --- Bereiche nebeneinander ---

/** Baut einen Bereich mit seiner Bedienung. Er ist danach noch nicht zu sehen. */
function buildPane(chat: Chat): Pane {
  const pane = createPane(chat, approvals, scheduleSave);
  chats.set(chat.id, chat);
  // Wer einen Bereich schließt, arbeitet nicht darin weiter.
  const enter = ({ target }: Event) => {
    if (!pane.closeButton.contains(target as Node)) activate(pane);
  };
  pane.root.addEventListener("pointerdown", enter);
  pane.root.addEventListener("focusin", enter);
  pane.composer.addEventListener("submit", (event) => {
    event.preventDefault();
    void sendMessage(pane);
  });
  pane.message.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void sendMessage(pane);
    }
  });
  pane.cancelButton.addEventListener("click", () => void cancelRun(pane));
  pane.projectButton.addEventListener("click", async () => {
    if (await chooseProject(pane)) pane.message.focus();
  });
  pane.closeButton.addEventListener("click", () => closePane(pane));
  return pane;
}

function activate(pane: Pane) {
  if (pane === active || !panes.includes(pane)) return;
  active = pane;
  renderActive();
}

/** Ändert die Aufteilung. Verläufe, die am Ende stehen, bleiben dort, auch wenn der Text neu umbricht. */
function rearrange(change: () => void) {
  const atBottom = panes.map(({ view }) => view).filter(isAtBottom);
  change();
  for (const view of atBottom) view.scrollTop = view.scrollHeight;
}

/** Öffnet einen Chat rechts neben dem aktiven. */
function addPane(chat: Chat) {
  if (panes.length >= MAX_PANES) return;
  opening++;
  const pane = buildPane(chat);
  rearrange(() => {
    active.root.after(pane.root);
    panes.splice(panes.indexOf(active) + 1, 0, pane);
    active = pane;
    fillPane(pane);
  });
  pane.root.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/** Schließt einen Bereich. Sein Chat bleibt in der Liste, ein laufender Auftrag arbeitet weiter. */
function closePane(pane: Pane) {
  if (panes.length < 2) return;
  keepDraft(pane);
  const hadFocus = pane.root.contains(document.activeElement);
  const index = panes.indexOf(pane);
  rearrange(() => {
    panes.splice(index, 1);
    pane.remove();
    if (pane === active) active = panes[Math.min(index, panes.length - 1)];
    renderActive();
  });
  if (hadFocus) active.message.focus();
}

// --- Chats ---

function startNewChat() {
  ide.revealChats();
  showChat(newChat(active.chat));
  active.message.focus();
}

/** Holt einen Chat. Von jedem gibt es nur ein Objekt, auch wenn er zweimal zugleich geladen wird. */
function loadChat(id: string): Promise<Chat> {
  const known = chats.get(id);
  if (known) return Promise.resolve(known);
  const pending = loading.get(id);
  if (pending) return pending;
  const request = invoke<Chat>("load_chat", { id })
    .then((loaded) => {
      const chat = repair(loaded);
      if (summaries.some((summary) => summary.id === id)) chats.set(id, chat);
      return chat;
    })
    .finally(() => loading.delete(id));
  loading.set(id, request);
  return request;
}

/** Benennt einen Chat um. updatedAt bleibt, damit er in der Liste nicht nach oben springt. */
async function renameChat(id: string, title: string) {
  const known = () => summaries.find((chat) => chat.id === id);
  const old = known()?.title;
  if (old === undefined) return;
  const show = (text: string) => {
    summaries = summaries.map((chat) => (chat.id === id ? { ...chat, title: text } : chat));
    chatList.draw();
  };
  show(title);
  try {
    const chat = await loadChat(id);
    // Während des Ladens kann er gelöscht worden sein und darf dann nicht zurückkommen.
    if (known()?.title !== title) return;
    chat.title = title;
    renderPaneHeads();
    scheduleSave(chat);
  } catch (err) {
    if (known()?.title === title) show(old);
    saveError.textContent = String(err);
  }
}

async function loadPaneChat(id: string) {
  const chat = await loadChat(id);
  // Das Backend registriert den Ordner vor dem ersten Zugriff der IDE.
  // Auch bei verschobenem Ordner bleibt der Verlauf lesbar.
  if (chat.projectPath) {
    await invoke("inspect_project", { path: chat.projectPath }).catch(console.warn);
  }
  return chat;
}

/** Zeigt einen Chat im aktiven Bereich oder daneben. Ist er schon zu sehen, wird sein Bereich aktiv. */
async function openChat(id: string, beside = false) {
  ide.revealChats();
  const request = ++opening;
  const pane = active;
  const visible = paneOf(id);
  if (visible) {
    activate(visible);
    visible.root.scrollIntoView({ block: "nearest", inline: "nearest" });
    return;
  }
  if (beside && panes.length >= MAX_PANES) return;
  try {
    const chat = await loadPaneChat(id);
    // Während des Ladens kann ein anderer Chat gewählt oder der Bereich geschlossen worden sein.
    if (request !== opening || !panes.includes(pane) || !chats.has(id)) return;
    if (beside) addPane(chat);
    else showChat(chat, pane);
  } catch (err) {
    note(active.chat, String(err), true);
  }
}

async function deleteChat(id: string) {
  if (runs.has(id)) return;
  try {
    clearTimeout(saveTimers.get(id));
    saveTimers.delete(id);
    await invoke("delete_chat", { id });
    summaries = summaries.filter((chat) => chat.id !== id);
    const deleted = chats.get(id);
    chats.delete(id);
    drafts.delete(id);
    forgetImages(id);
    approvals.clear(id);
    const pane = paneOf(id);
    if (!pane) chatList.draw();
    else if (panes.length > 1) closePane(pane);
    else showChat(newChat(deleted));
  } catch (err) {
    note(active.chat, String(err), true);
  }
}

// --- Aufträge ---

function beginRun(chat: Chat, run: Pick<Run, "mode" | "goal"> & Partial<Run>): Run {
  const full: Run = {
    images: [],
    waiting: new Set(),
    cancelled: false,
    finished: new Set(),
    answers: new Map(),
    ...run,
  };
  runs.set(chat.id, full);
  renderRun(chat);
  return full;
}

function endRun(chat: Chat) {
  runs.delete(chat.id);
  approvals.clear(chat.id);
  for (const entry of stopTools(chat.entries)) update(chat, entry);
  touch(chat);
  void saveNow(chat);
  renderRun(chat);
}

/** Ob im Projekt dieses Chats gerade noch ein anderer Chat arbeitet. */
function projectIsBusy(chat: Chat): boolean {
  return [...runs.keys()].some((id) => id !== chat.id && samePath(chats.get(id)?.projectPath ?? "", chat.projectPath));
}

/** Schickt einen Auftrag ab. Wurde inzwischen abgebrochen, holt es das Abbrechen nach. */
async function dispatch(chat: Chat, run: Run, key: string, request: Record<string, unknown>) {
  await invoke("send_message", {
    request: {
      chatId: chat.id,
      projectPath: chat.projectPath,
      resumeId: null,
      worker: null,
      readOnly: false,
      title: chat.title,
      ...request,
    },
  });
  if (run.cancelled) await invoke("cancel_agent", { agent: key });
}

const modelFor = (chat: Chat, agentId: string): Model => {
  const chosen = chat.agents.find(({ id }) => id === agentId)?.model ?? DEFAULT_MODEL;
  return models.find(({ id }) => id === chosen.id) ?? chosen;
};

let editorChat = active.chat;
let editorRoot = editorChat.projectPath;
let editorRequests = new AbortController();
const disposeEditorAI = installEditorAI({
  getRoot: () => active.chat.projectPath || null,
  request(input, signal) {
    const { chat } = active;
    const root = chat.projectPath;
    const { id, params } = modelFor(chat, chat.agents[0].id);
    return requestEditorAI(root, { id, params }, input, AbortSignal.any([signal, editorRequests.signal]));
  },
});
window.addEventListener("pagehide", disposeEditorAI, { once: true });

function projectProblems(root: string) {
  if (diagnostics.project !== root) return "";
  const rows: string[] = [];
  for (const [path, items] of diagnostics.files) {
    if (!safeFile(path)) continue;
    for (const item of items) {
      if ("source" in item && item.source === "terminal") continue;
      rows.push(JSON.stringify({ path, line: item.line, severity: item.severity, message: item.message }));
      if (rows.length >= 50) return rows.join("\n") + "\n[begrenzt]";
    }
  }
  return rows.join("\n");
}

/** Ob es etwas zu senden gibt. Solange ein Bild groß zu sehen ist, gehört die Tastatur ihm. */
function canSend({ chat, message, images }: Pane): boolean {
  if (runs.has(chat.id) || document.querySelector("dialog[open]")) return false;
  return Boolean(message.value.trim()) || images.hasImages();
}

async function sendMessage(pane: Pane) {
  const { chat, message } = pane;
  if (!canSend(pane) || !pane.images.ready()) return;
  const ask = askChats.has(chat.id);
  if (!ask && askTerminal?.hasDraft(pane)) {
    askChats.add(chat.id);
    pane.renderAsk(false);
    return;
  }
  if (!chat.projectPath) {
    if (!(await chooseProject(pane))) return;
    // Während der Ordnerwahl kann sich der Bereich, der Chat oder die Nachricht geändert haben.
    if (askChats.has(chat.id) !== ask || paneOf(chat.id) !== pane || !canSend(pane) || !pane.images.ready()) return;
  }

  const parallel = projectIsBusy(chat);
  const text = message.value.trim();
  const newImages = pane.images.take();
  const images: ImageRef[] = newImages.map(({ id, mimeType }) => ({ id, mimeType }));
  message.value = "";

  const mode = leadMode(ask, chat.agents.length);
  const key = `${chat.id}:lead`;
  const goal = requestText(text);
  const controller = new AbortController();
  const run = beginRun(chat, { mode, goal, images, controller });
  const root = chat.projectPath;
  const { id, params } = modelFor(chat, chat.agents[0].id);
  try {
    const selected = sourcesFor(chat, mode);
    const once = selected.includes("terminal");
    if (once) {
      (chat.contextOptions ??= {})[mode] = selected.filter(key => key !== "terminal");
      scheduleSave(chat);
    }
    const blocked = askTerminal?.blocksFallback(pane);
    const snapshot = ask && askTerminal ? askTerminal.consume(pane, text) : "";
    const referenced = /(?:lies|lese|prüfe|siehe|schau|read|check).{0,35}\bterminal\b|\b(?:fehler|error|ausgabe|output) (?:im|in the|vom) terminal\b/i.test(text);
    const terminal = terminalContext && (snapshot || (!blocked && (once || referenced))) ? () => snapshot || readTerminal(root, 100) : undefined;
    const context = await collectContext(chat, mode, JSON.stringify([id, params]), text, images, {
      editor: (path, query, open, paths) => askEditor(path, query, undefined, undefined, open, paths),
      problems: projectProblems,
      project: requestProjectContext,
      terminal,
    }, controller.signal);
    await saveImages(chat.id, newImages);
    controller.signal.throwIfAborted();
    if (chat.projectPath !== root) throw new DOMException("Projekt gewechselt", "AbortError");
    run.scope = context.scope;
    run.sessionId = context.resumeId ?? undefined;
    run.images = context.images;
    for (const entry of chat.entries) {
      if (replacesPlan(mode, entry)) {
        entry.status = "discarded";
        update(chat, entry);
      }
    }
    if (chat.title === defaultTitle && !chat.entries.some(({ kind }) => kind === "user")) chat.title = titleFrom(text);
    const attachments = context.images;
    const question = ask ? askPrompt(text, [], "", "", attachments.map(image => image.id), context.data) : undefined;
    chat.leadSession = null;
    chat.sessionScope = undefined;
    chat.sessionThrough = undefined;
    add(chat, { kind: "user", text, images, mode, sources: context.sources, used: context.used });
    if (!ask && parallel) note(chat, PARALLEL_NOTE);
    const view = paneOf(chat.id)?.view;
    if (view) view.scrollTop = view.scrollHeight;
    touch(chat);

    run.waiting.add(key);
    const prompt = question ?? (mode === "planning"
      ? planningPrompt(goal, chat.agents, attachments.length > 0)
      : soloPrompt(goal, parallel, id !== codex.id));
    await dispatch(chat, run, key, {
      text: ask ? prompt : context.data + prompt,
      images: attachments,
      // Die Tauri-Brücke reicht das Modell als JSON unverändert weiter.
      model: ask ? { id, params, ask: true } : { id, params },
      resumeId: context.resumeId,
      readOnly: mode !== "solo",
      task: goal,
    });
  } catch (err) {
    putBackText(chat, text);
    putBackImages(chat.id, newImages);
    note(chat, String(err), true);
    endRun(chat);
  }
}

async function cancelRun(pane: Pane) {
  const { chat } = pane;
  const run = runs.get(chat.id);
  if (!run) return;
  run.cancelled = true;
  run.controller?.abort();
  renderControls(pane);
  for (const agent of run.waiting) {
    await invoke("cancel_agent", { agent }).catch((err) => note(chat, String(err), true));
  }
}

function leadFinished(chat: Chat, run: Run) {
  if (run.mode === "planning") {
    try {
      const tasks = parsePlan(run.answers.get("lead") ?? "", chat.agents.map(({ id }) => id));
      if (tasks) add(chat, { kind: "plan", id: newId(), goal: run.goal, images: run.images, tasks, status: "open" });
    } catch (err) {
      note(chat, `${err instanceof Error ? err.message : err} Bitte schick deine Nachricht noch einmal.`, true);
    }
  }
}

async function startPlan(chat: Chat, plan: PlanEntry) {
  if (askChats.has(chat.id) || runs.has(chat.id) || plan.status !== "open") return;
  const missing = plan.tasks.find((task) => !chat.agents.some(({ id }) => id === task.agent));
  if (missing) {
    note(chat, `${agentName(missing.agent)} aus dem Plan gibt es nicht mehr. Bitte lass neu planen.`, true);
    return;
  }

  const keyOf = (agent: string) => `${chat.id}:${plan.id}:${agent}`;
  const run = beginRun(chat, { mode: "team", goal: plan.goal, plan });
  plan.status = "running";
  update(chat, plan);
  if (projectIsBusy(chat)) note(chat, PARALLEL_NOTE);
  try {
    await invoke("prepare_team", {
      projectPath: chat.projectPath,
      chatId: chat.id,
      planId: plan.id,
      agentIds: plan.tasks.map(({ agent }) => agent),
    });
  } catch (err) {
    plan.status = "open";
    update(chat, plan);
    note(chat, String(err), true);
    endRun(chat);
    return;
  }

  // Erst alle eintragen, damit ein schneller Agent die Runde nicht zu früh beendet.
  run.waiting = new Set(plan.tasks.map(({ agent }) => keyOf(agent)));
  for (const task of plan.tasks) {
    const key = keyOf(task.agent);
    if (run.cancelled) {
      run.waiting.delete(key);
      continue;
    }
    const { id, params } = modelFor(chat, task.agent);
    try {
      await dispatch(chat, run, key, {
        text: workerPrompt(plan, task),
        images: plan.images ?? [],
        model: { id, params },
        worker: { planId: plan.id, agentId: task.agent },
        title: `${chat.title}, ${agentName(task.agent)}`,
        task: task.title,
      });
    } catch (err) {
      run.waiting.delete(key);
      note(chat, `${agentName(task.agent)}: ${err}`, true);
    }
  }
  if (run.waiting.size === 0 && run.mode === "team") await finishTeam(chat, run, plan);
}

async function finishTeam(chat: Chat, run: Run, plan: PlanEntry) {
  run.mode = "merging";
  // Jetzt arbeitet kein Agent mehr, der noch auf eine Antwort warten könnte.
  approvals.clear(chat.id);
  renderRun(chat);
  try {
    const outcomes = await invoke<Outcome[]>("finish_team", {
      projectPath: chat.projectPath,
      chatId: chat.id,
      planId: plan.id,
      work: plan.tasks.map(({ agent, title }) => ({
        agentId: agent,
        label: `${agentName(agent)}: ${title}`,
        merge: !run.cancelled && run.finished.has(agent),
      })),
    });
    plan.status = "done";
    for (const outcome of outcomes) {
      note(chat, describeOutcome(outcome), outcome.status === "conflict" || outcome.status === "failed");
    }
    plan.report = chat.leadContext = roundReport(plan, outcomes, run.answers);
  } catch (err) {
    plan.status = "interrupted";
    note(chat, String(err), true);
  }
  update(chat, plan);
  endRun(chat);
}

async function mergeInterrupted(chat: Chat, plan: PlanEntry) {
  if (runs.has(chat.id)) return;
  const finished = new Set(plan.tasks.map(({ agent }) => agent));
  await finishTeam(chat, beginRun(chat, { mode: "merging", goal: plan.goal, plan, finished }), plan);
}

/** Verarbeitet das Ende eines Agenten und schließt den Auftrag ab, wenn es der letzte war. */
function settle(chat: Chat, run: Run, key: string, agent: string, ok: boolean) {
  if (!run.waiting.delete(key)) return;
  for (const entry of stopTools(chat.entries, agent)) update(chat, entry);
  if (run.plan) {
    if (ok) run.finished.add(agent);
    if (run.waiting.size === 0) void finishTeam(chat, run, run.plan);
    return;
  }
  if (ok && !run.cancelled) {
    leadFinished(chat, run);
    if (run.mode !== "ask" && run.sessionId && run.scope) {
      chat.leadSession = run.sessionId;
      chat.sessionScope = run.scope;
      chat.sessionThrough = chat.entries.length;
      chat.leadContext = "";
    }
  }
  endRun(chat);
}

function answerAgent(agent: string, requestId: string, answer: Record<string, unknown>) {
  invoke("answer_agent", { agent, requestId, answer }).catch((err) => console.error(err));
}

/** Liest das Terminal für einen Agenten. Er bekommt immer eine Antwort, sonst würde er ewig warten. */
function readTerminal(projectPath: string, lines: number): string | null {
  try {
    if (!projectPath || projectPath !== active.chat.projectPath) return null;
    const raw = terminalPanel.read(projectPath, lines);
    return raw ? terminalContext?.cleanTerminal(raw) || null : null;
  } catch (err) {
    console.error(err);
    return null;
  }
}

function handleEvent(event: AgentEvent) {
  if (event.type === "codexLogin" || event.type === "codexLogout") {
    login.disabled = logout.disabled = false;
    let result = event.message;
    if (event.type === "codexLogin" && event.ok && loginChat === active.chat && !runs.has(loginChat.id)) {
      for (const agent of loginChat.agents) agent.model = codex;
      scheduleSave(loginChat);
      renderAgents(active);
      result = "Angemeldet. Alle Agenten in diesem Chat verwenden ChatGPT.";
    }
    accountStatus(loginStatus, ...codexResult(event.type === "codexLogin", event.ok, result));
    loginChat = undefined;
    return;
  }
  if (event.type === "exited") {
    if (login.disabled) accountStatus(loginStatus, "error", "Kontovorgang unterbrochen. Versuche es erneut.");
    login.disabled = logout.disabled = false;
    for (const [chatId, run] of [...runs]) {
      const chat = chats.get(chatId);
      if (!chat || run.waiting.size === 0) continue;
      note(chat, "Der Hilfsprozess wurde unerwartet beendet.", true);
      for (const key of [...run.waiting]) settle(chat, run, key, key.split(":")[2] ?? chat.agents[0].id, false);
    }
    return;
  }

  const [chatId, , worker] = event.agent.split(":");
  const chat = chats.get(chatId);
  const run = runs.get(chatId);
  if (event.type === "withdrawn") return approvals.withdraw(event.agent, event.requestId);
  if (event.type === "approval" || event.type === "terminal") {
    const working = chat && run?.waiting.has(event.agent) && run.mode !== "ask" && !run.cancelled;
    if (event.type === "terminal") {
      // Terminaldaten werden nur einmalig vor dem Versand ausgewählt.
      const text = null;
      answerAgent(event.agent, event.requestId, { text });
    } else if (working) {
      approvals.add(event.agent, event.requestId, event.request);
    } else {
      answerAgent(event.agent, event.requestId, { decision: "reject" });
    }
    return;
  }
  if (!chat || !run) return;
  const agent = agentOf(event.agent);
  const prefix = chat.agents.length > 1 ? `${agentName(agent)}: ` : "";

  switch (event.type) {
    case "started":
      break;
    case "session":
      if (!worker && run.mode !== "ask" && run.waiting.has(event.agent)) run.sessionId = event.sessionId;
      break;
    case "text": {
      const answerKey = worker ?? "lead";
      run.answers.set(answerKey, (run.answers.get(answerKey) ?? "") + event.text);
      const entry = addText(chat.entries, agent, event.text);
      if (run.mode === "ask" && entry.kind === "text") {
        // Auch über mehrere Deltas verteilte Planbeispiele als Code anzeigen.
        entry.text = askAnswer(entry.text);
      }
      update(chat, entry);
      break;
    }
    case "tool":
      update(chat, addTool(chat.entries, agent, event.callId, event.name, event.status));
      break;
    case "note":
      note(chat, prefix + event.text);
      break;
    case "done": {
      const tokens = event.tokens ? `, ${event.tokens.toLocaleString("de-DE")} Tokens` : "";
      if (event.status === "finished") note(chat, `${prefix}Fertig${tokens}`);
      else if (event.status === "cancelled") note(chat, `${prefix}Abgebrochen`);
      else note(chat, prefix + (event.message ?? "Mit einem Fehler stehen geblieben."), true);
      settle(chat, run, event.agent, agent, event.status === "finished");
      break;
    }
    case "error":
      note(chat, prefix + event.message, true);
      settle(chat, run, event.agent, agent, false);
      if (event.kind === "limit") note(chat, "Unter KI-Konten kannst du zu ChatGPT wechseln und die Anfrage erneut senden.");
      if (event.kind === "auth" || event.kind === "codexAuth") {
        showKeyPanel(true);
        if (event.kind === "auth") accountStatus(keyStatus, "error", "Cursor konnte den Schlüssel nicht bestätigen.");
        else accountStatus(loginStatus, "error", "Bitte prüfe deine ChatGPT-Anmeldung.");
      }
      break;
  }
}

// --- API-Schlüssel und Modelle ---

async function saveKey() {
  keySave.disabled = true;
  accountStatus(keyStatus, "pending", "Schlüssel wird geprüft …");
  try {
    await invoke<string>("save_api_key", { key: keyInput.value });
    keyInput.value = "";
    showKeyPanel(false);
    accountStatus(keyStatus, ...cursorStatus(true));
    notify("Cursor-Schlüssel gespeichert.");
    await loadModels();
  } catch {
    accountStatus(keyStatus, "error", "Speichern fehlgeschlagen. Prüfe den Cursor-Schlüssel und die Verbindung.");
  } finally {
    keySave.disabled = runs.size > 0;
  }
}

async function deleteKey() {
  accountStatus(keyStatus, "pending", "Schlüssel wird gelöscht …");
  try {
    await invoke("delete_api_key");
    models = [DEFAULT_MODEL, codex];
    accountStatus(keyStatus, "empty", "Der Schlüssel wurde gelöscht.");
    if (keyPanel.hidden) notify("Cursor-Schlüssel gelöscht.");
    panes.forEach(renderAgents);
  } catch {
    accountStatus(keyStatus, "error", "Löschen fehlgeschlagen. Prüfe die Windows-Anmeldeinformationsverwaltung.");
  }
}

async function loadModels() {
  try {
    models = [...await invoke<Model[]>("list_models"), codex];
    modelError = "";
  } catch (err) {
    modelError = String(err);
  }
  panes.forEach(renderAgents);
}

// --- Projektordner ---

async function chooseProject(pane: Pane): Promise<boolean> {
  projectButton.setAttribute("aria-busy", "true");
  try {
    const path = await open({ directory: true, title: "Projektordner wählen" });
    return path && panes.includes(pane) ? await openProject(path, pane) : false;
  } catch {
    notify("Ordnerauswahl konnte nicht geöffnet werden. Versuche es erneut.", true);
    return false;
  } finally {
    projectButton.removeAttribute("aria-busy");
  }
}

/** Öffnet einen Ordner als Projekt, nach der Auswahl oder über `codlero .` im Terminal. */
async function openProject(path: string, pane = active): Promise<boolean> {
  try {
    const project = await invoke<Project>("inspect_project", { path });
    const place = { projectPath: project.path, projectName: project.name };
    localStorage.setItem(PROJECT_STORAGE, project.path);
    const { chat } = pane;
    if (samePath(chat.projectPath, project.path)) return true;
    // Ein Verlauf gehört zu seinem Projekt, ein anderer Ordner beginnt deshalb einen neuen Chat.
    // Ein laufender Auftrag arbeitet im alten Chat weiter.
    if (chat.projectPath && (chat.entries.length > 0 || runs.has(chat.id))) {
      showChat(newChat({ ...place, agents: chat.agents }), pane);
    } else {
      Object.assign(chat, place);
      renderControls(pane);
    }
    return true;
  } catch (err) {
    note(pane.chat, "Projekt konnte nicht geöffnet werden. Prüfe Pfad und Zugriffsrechte. " + String(err), true);
    return false;
  }
}

// --- Start ---

setupSendKeys(
  () => active,
  () => document.body.dataset.focus !== "editor" && canSend(active),
);
blockStrayDrops();
projectButton.addEventListener("click", () => void chooseProject(active));
newChatButton.title += " (Strg+N)";
newChatButton.setAttribute("aria-keyshortcuts", "Control+N");
newChatButton.addEventListener("click", startNewChat);
splitButton.addEventListener("click", () => {
  ide.revealChats();
  addPane(newChat(active.chat));
  active.message.focus();
});
terminalButton.addEventListener("click", () => terminalPanel.toggle());
filesButton.addEventListener("click", toggleFiles);
gitButton.addEventListener("click", toggleGit);
followPanel(terminalRoot, terminalButton, "aria-pressed");
followPanel(filesRoot, filesButton, "aria-pressed");
followPanel(gitRoot, gitButton, "aria-pressed");
followPanel(keyPanel, keyButton, "aria-expanded");
setupSidebar(sidebar, sidebarButton);
sidebar.append(createResizer(sidebar, { edge: "right", name: "sidebar", label: "Breite der Chatliste" }));
terminalRoot.append(createResizer(terminalRoot, { edge: "top", name: "terminal", label: "Höhe des Terminals" }));
filesRoot.append(createResizer(filesRoot, { edge: "left", name: "files", label: "Breite der Dateien" }));
gitRoot.append(createResizer(gitRoot, { edge: "left", name: "git", label: "Breite von Git" }));
window.addEventListener("focus", () => {
  void gitPanel.refresh();
  filesPanel.refresh();
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
  // Im Terminal gehört Escape dem laufenden Programm.
  if (terminalRoot.contains(event.target as Node) ||
      (event.target instanceof Element && event.target.closest("#ide-editor, #ide-search, #ide-problems"))) return;
  if (!keyPanel.hidden && !gitRoot.contains(event.target as Node)) showKeyPanel(false);
  else if (!gitRoot.hidden) gitPanel.toggle();
});
document.addEventListener("keydown", (event) => {
  if (!event.ctrlKey || event.shiftKey || event.altKey || event.metaKey || event.defaultPrevented) return;
  const key = event.key.toLowerCase();
  if (key !== "n" && key !== "k") return;
  // Im Terminal gehören beide Tasten der Shell, vor einem offenen Dialog bleibt die Seite dahinter stehen.
  if (terminalRoot.contains(event.target as Node) || document.querySelector("dialog[open]")) return;
  event.preventDefault();
  if (event.repeat) return;
  if (key === "n") return startNewChat();
  // Der Knopf merkt sich auch, dass die Seitenleiste wieder offen ist.
  if (sidebar.hidden) sidebarButton.click();
  chatList.focusSearch();
});
keyButton.addEventListener("click", () => showKeyPanel(Boolean(keyPanel.hidden)));
async function changeChatGPTAccount(signOut: boolean) {
  loginChat = signOut ? undefined : active.chat;
  login.disabled = logout.disabled = true;
  accountStatus(loginStatus, "pending", signOut ? "Abmeldung läuft …" : "Konto wird geprüft. Schließe bei Bedarf die Anmeldung im Browser ab …");
  try {
    await invoke(signOut ? "logout_chatgpt" : "login_chatgpt");
  } catch {
    login.disabled = logout.disabled = false;
    accountStatus(loginStatus, "error", signOut ? "Abmeldung fehlgeschlagen. Versuche es erneut." : "Anmeldung fehlgeschlagen. Versuche es erneut.");
  }
}
login.addEventListener("click", () => void changeChatGPTAccount(false));
logout.addEventListener("click", () => void changeChatGPTAccount(true));
keyPanel.addEventListener("submit", (event) => {
  event.preventDefault();
  void saveKey();
});
keyDelete.addEventListener("click", () => void deleteKey());
element("key-link").addEventListener("click", () => void openUrl(KEY_PAGE).catch(() =>
  accountStatus(keyStatus, "error", "Die Cursor-Seite konnte nicht geöffnet werden. Prüfe deinen Standardbrowser.")));
window.addEventListener("pagehide", () => {
  for (const id of [...saveTimers.keys()]) {
    const chat = chats.get(id);
    if (chat) void saveNow(chat);
  }
});

/** Öffnet die Chats, die zuletzt nebeneinander standen. `false` heißt, es gibt keinen davon mehr. */
async function restorePanes(): Promise<boolean> {
  const known = summaries.map(({ id }) => id);
  const lastActive = localStorage.getItem(CHAT_STORAGE) ?? "";
  const saved = savedPanes(localStorage.getItem(PANES_STORAGE), known);
  // Ältere Versionen kannten nur einen Bereich.
  const ids = saved.length ? saved : known.filter((id) => id === lastActive);
  const results = await Promise.allSettled(ids.map(loadPaneChat));

  let count = 0;
  const errors: string[] = [];
  for (const result of results) {
    if (result.status === "rejected") errors.push(String(result.reason));
    else if (count++) addPane(result.value);
    else showChat(result.value);
  }
  const last = paneOf(lastActive);
  if (last) activate(last);
  for (const text of errors) note(active.chat, text, true);
  return count > 0;
}

async function start() {
  await getCurrentWindow().listen<AgentEvent>("agent-event", ({ payload }) => handleEvent(payload));
  summaries = await invoke<ChatSummary[]>("list_chats");

  const lastProject = localStorage.getItem(PROJECT_STORAGE);
  const requested = await takeProjectToOpen();
  if (requested) {
    await openProject(requested);
  } else if (!(await restorePanes()) && lastProject) {
    // Der Ordner kann inzwischen verschoben oder gelöscht sein.
    const project = await invoke<Project>("inspect_project", { path: lastProject }).catch(() => null);
    if (project) Object.assign(active.chat, { projectPath: project.path, projectName: project.name });
  }
  renderControls(active);


  const stored = await invoke<boolean>("has_api_key").catch(() => {
    accountStatus(keyStatus, "error", "Der Cursor-Schlüsselspeicher ist nicht erreichbar.");
    return null;
  });
  if (stored === null) return;
  accountStatus(keyStatus, ...cursorStatus(stored));
  if (stored) await loadModels();
  else if (active.chat.agents.some(a => a.model.id !== codex.id)) showKeyPanel(true);
}

start().catch((err) => note(active.chat, String(err), true));
