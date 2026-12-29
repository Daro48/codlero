import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { DEFAULT_MODEL, MAX_AGENTS, addAgent, addText, addTool, newChat, newId, repair, samePath, stopTools, titleFrom } from "./chat.ts";
import {
  agentName,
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
import { createFilesPanel } from "./files.ts";
import { createGitPanel } from "./git-panel.ts";
import { createImageInput, imageGallery, saveImages } from "./images.ts";
import { listenForProjects } from "./open-project.ts";
import { createTerminalPanel } from "./terminal.ts";
import { setupSendKeys } from "./ui-keys.ts";
import { followPanel, setupSidebar } from "./ui-layout.ts";
import { createResizer } from "./ui-resize.ts";
import { type EntryActions, make, renderEntry } from "./view.ts";

type Project = { path: string; name: string; isEmpty: boolean };
type RepoState = { isRepo: boolean; changes: number };

/** Ein laufender Auftrag in einem Chat. */
type Run = {
  mode: "solo" | "planning" | "team" | "merging";
  /** Namen der Agenten, auf deren Ende noch gewartet wird. */
  waiting: Set<string>;
  cancelled: boolean;
  goal: string;
  /** Bilder, die zu einem Plan aus diesem Auftrag gehören. */
  images: ImageRef[];
  plan?: PlanEntry;
  finished: Set<string>;
  answers: Map<string, string>;
};

const KEY_PAGE = "https://cursor.com/dashboard/integrations";
const PROJECT_STORAGE = "codlero.project";
const CHAT_STORAGE = "codlero.chat";
const SAVE_DELAY = 400;
const PARALLEL_NOTE = "Ein anderer Chat arbeitet gerade im selben Projekt.";

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Element #${id} fehlt`);
  return found as T;
}

const chatList = element("chat-list");
const chatView = element("chat");
const welcome = element("welcome");
const agentBar = element("agents");
const composer = element<HTMLFormElement>("composer");
const message = element<HTMLTextAreaElement>("message");
const sendButton = element<HTMLButtonElement>("send");
const cancelButton = element<HTMLButtonElement>("cancel");
const projectButton = element<HTMLButtonElement>("project-button");
const projectLabel = element("project-name");
const projectHint = element("project-hint");
const welcomeProject = element<HTMLButtonElement>("welcome-project");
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
let models: Model[] = [];
let modelError = "";
let current: Chat = newChat();
const chats = new Map<string, Chat>([[current.id, current]]);
const runs = new Map<string, Run>();
const saveTimers = new Map<string, number>();
let nodes = new Map<Entry, HTMLElement>();
/** Getippte, noch nicht gesendete Texte der Chats, die gerade nicht offen sind. */
const drafts = new Map<string, string>();
/** Zählt mit, welcher Chat zuletzt geöffnet werden sollte. */
let opening = 0;

// --- Speichern ---

async function saveNow(chat: Chat) {
  clearTimeout(saveTimers.get(chat.id));
  saveTimers.delete(chat.id);
  try {
    await invoke("save_chat", { chat });
  } catch (err) {
    console.error(err);
    element("save-error").textContent = String(err);
  }
}

function scheduleSave(chat: Chat) {
  if (chat.entries.length === 0 || saveTimers.has(chat.id)) return;
  saveTimers.set(chat.id, window.setTimeout(() => void saveNow(chat), SAVE_DELAY));
}

function touch(chat: Chat) {
  chat.updatedAt = Date.now();
  if (chat === current) localStorage.setItem(CHAT_STORAGE, chat.id);
  const { id, title, projectName, updatedAt } = chat;
  summaries = [{ id, title, projectName, updatedAt }, ...summaries.filter((other) => other.id !== id)];
  renderChatList();
  scheduleSave(chat);
}

// --- Anzeige ---

const entryActions: EntryActions = {
  images: imageGallery,
  start: (plan) => void startPlan(current, plan),
  discard: (plan) => {
    plan.status = "discarded";
    update(current, plan);
  },
  merge: (plan) => void mergeInterrupted(current, plan),
  gitHint: async () => {
    const chat = current;
    try {
      const state = await invoke<RepoState>("repo_state", { projectPath: chat.projectPath });
      return startHint(state, projectIsBusy(chat));
    } catch (err) {
      return String(err);
    }
  },
};

/** Zeichnet einen Eintrag neu oder hängt ihn an, falls sein Chat gerade offen ist. */
function update(chat: Chat, entry: Entry) {
  scheduleSave(chat);
  if (chat !== current) return;
  const atBottom = chatView.scrollHeight - chatView.scrollTop - chatView.clientHeight < 60;
  let node = nodes.get(entry);
  if (!node) {
    node = make("div");
    nodes.set(entry, node);
    chatView.append(node);
    welcome.hidden = true;
  }
  renderEntry(node, chat, entry, entryActions);
  if (atBottom) chatView.scrollTop = chatView.scrollHeight;
}

function add(chat: Chat, entry: Entry) {
  chat.entries.push(entry);
  update(chat, entry);
}

const note = (chat: Chat, text: string, error = false) => add(chat, { kind: "note", text, error });

function renderChatList() {
  // Beim Neuzeichnen verliert ein Knopf in der Liste sonst den Fokus.
  const focused = chatList.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
  const focusedId = focused?.closest("li")?.dataset.id;
  chatList.replaceChildren(
    ...summaries.map(({ id, title, projectName }) => {
      const item = make("li");
      const busy = runs.has(id);
      const work = approvals.waiting(id) ? "Wartet auf deine Erlaubnis" : "Arbeitet …";
      item.dataset.id = id;
      item.classList.toggle("active", id === current.id);
      item.classList.toggle("busy", busy);
      const openButton = make("button", "chat-open");
      openButton.type = "button";
      openButton.title = title;
      if (id === current.id) openButton.setAttribute("aria-current", "true");
      const place = [busy ? work : "", projectName].filter(Boolean).join(" · ");
      openButton.append(make("span", "chat-title", title), make("span", "hint", place));
      openButton.addEventListener("click", () => void openChat(id));

      const remove = make("button", "chat-delete", "×");
      remove.type = "button";
      remove.title = busy ? "Solange Agenten arbeiten, lässt sich der Chat nicht löschen" : "Chat löschen";
      remove.setAttribute("aria-label", `Chat „${title}“ löschen`);
      remove.disabled = busy;
      remove.addEventListener("click", () => {
        if (remove.dataset.confirm) return void deleteChat(id);
        remove.dataset.confirm = "1";
        remove.textContent = "Löschen?";
        remove.setAttribute("aria-label", `Chat „${title}“ wirklich löschen?`);
      });
      remove.addEventListener("blur", () => {
        delete remove.dataset.confirm;
        remove.textContent = "×";
        remove.setAttribute("aria-label", `Chat „${title}“ löschen`);
      });
      item.append(openButton, remove);
      return item;
    }),
  );
  if (!focused || !focusedId) return;
  const item = [...chatList.children].find((node) => (node as HTMLElement).dataset.id === focusedId);
  item?.querySelector<HTMLElement>(`.${focused.className}`)?.focus({ preventScroll: true });
}

/** Der geklickte Knopf ist nach dem Neuzeichnen weg, der Fokus bleibt so trotzdem in der Leiste. */
function focusAgents() {
  [...agentBar.querySelectorAll<HTMLElement>("select, .plus:enabled")].at(-1)?.focus();
}

function renderAgents() {
  const busy = runs.has(current.id);
  const chips = current.agents.map((agent) => {
    const chip = make("div", "agent-chip");
    const select = make("select");
    select.title = `Modell für ${agentName(agent.id)}`;
    const options = models.some(({ id }) => id === agent.model.id) ? models : [agent.model, ...models];
    select.append(...options.map(({ id, name }) => new Option(name, id, false, id === agent.model.id)));
    select.disabled = busy;
    select.addEventListener("change", () => {
      agent.model = options.find(({ id }) => id === select.value) ?? agent.model;
      scheduleSave(current);
    });
    chip.append(make("span", "", agentName(agent.id)), select);

    if (current.agents.length > 1) {
      const remove = make("button", "quiet", "×");
      remove.type = "button";
      remove.title = `${agentName(agent.id)} entfernen`;
      remove.disabled = busy;
      remove.addEventListener("click", () => {
        current.agents = current.agents.filter((other) => other !== agent);
        scheduleSave(current);
        renderAgents();
        focusAgents();
      });
      chip.append(remove);
    }
    return chip;
  });

  const plus = make("button", "plus", "+");
  plus.type = "button";
  plus.title = current.agents.length < MAX_AGENTS ? "Agent hinzufügen" : `Mehr als ${MAX_AGENTS} Agenten gehen nicht`;
  plus.setAttribute("aria-label", "Agent hinzufügen");
  plus.disabled = busy || current.agents.length >= MAX_AGENTS;
  plus.addEventListener("click", () => {
    current.agents = addAgent(current.agents);
    scheduleSave(current);
    renderAgents();
    focusAgents();
  });
  agentBar.replaceChildren(...chips, plus);

  if (modelError) {
    const retry = make("button", "link", "Modelle neu laden");
    retry.type = "button";
    retry.addEventListener("click", () => void loadModels());
    agentBar.append(make("span", "hint error", modelError), retry);
  } else if (current.agents.length > 1) {
    agentBar.append(make("span", "hint", `${agentName(current.agents[0].id)} koordiniert und arbeitet mit.`));
  }
}

/** Welcher Agent eines Chats hinter dem Namen steckt, den das Backend benutzt. */
function agentOf(key: string): string {
  const [chatId, , worker] = key.split(":");
  return worker ?? chats.get(chatId)?.agents[0].id ?? "a1";
}

const approvals = createApprovals(element("approvals"), {
  chatId: () => current.id,
  agentLabel: (key) => agentName(agentOf(key)),
  changed: renderChatList,
});
const gitPanel = createGitPanel(gitRoot, {
  projectPath: () => current.projectPath,
  projectBusy: () => runs.has(current.id) || projectIsBusy(current),
});
const terminalPanel = createTerminalPanel(terminalRoot, { projectPath: () => current.projectPath });
const filesPanel = createFilesPanel(filesRoot, { projectPath: () => current.projectPath });
const imageInput = createImageInput(
  {
    message,
    previews: element("image-previews"),
    hint: element("image-hint"),
    addButton: element<HTMLButtonElement>("image-add"),
    picker: element<HTMLInputElement>("image-picker"),
    dropArea: element("workspace"),
    dropMark: element("image-drop"),
  },
  { chatId: () => current.id },
);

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
  renderChatList();
  for (const hint of chatView.querySelectorAll(".git-hint")) {
    void entryActions.gitHint().then((text) => (hint.textContent = text));
  }
}

/** Nach einer Änderung am Auftrag eines Chats. Im Hintergrund bleibt die Bedienung des offenen Chats unberührt. */
function renderRun(chat: Chat) {
  if (chat === current) renderControls();
  else renderShared();
}

function renderControls() {
  terminalPanel.refresh();
  const run = runs.get(current.id);
  sendButton.hidden = Boolean(run);
  cancelButton.hidden = !run;
  cancelButton.disabled = !run || run.cancelled || run.mode === "merging";
  projectButton.disabled = Boolean(run);
  projectLabel.textContent = current.projectName || "Projektordner wählen";
  const projectTip = run ? "Solange Agenten arbeiten, lässt sich der Ordner nicht wechseln." : "Anderen Ordner wählen";
  projectButton.title = current.projectPath ? `${current.projectPath}\n${projectTip}` : "Ordner wählen, in dem die Agenten arbeiten";
  welcomeProject.hidden = Boolean(current.projectPath);
  projectHint.textContent = current.projectPath
    ? `„${current.projectName}“ ist ausgewählt.`
    : "In diesem Ordner arbeiten die Agenten. Er darf auch leer sein.";
  element("project-step").classList.toggle("done", Boolean(current.projectPath));
  renderAgents();
  renderShared();
}

/** Hebt den Text des offenen Chats auf, bevor ein anderer erscheint. */
function keepDraft() {
  const { id, title, projectName, updatedAt, entries } = current;
  // Ein gerade gelöschter Chat braucht nichts mehr.
  if (!chats.has(id)) return;
  if (message.value) drafts.set(id, message.value);
  if (entries.length > 0 || runs.has(id)) return;
  // Ohne Nachricht ist der Chat nicht gespeichert. Über die Liste kommt man trotzdem zum Entwurf zurück.
  const others = summaries.filter((other) => other.id !== id);
  const started = Boolean(message.value.trim()) || imageInput.hasImages();
  summaries = started ? [{ id, title, projectName, updatedAt }, ...others] : others;
}

function showChat(chat: Chat) {
  opening++;
  keepDraft();
  current = chat;
  chats.set(chat.id, chat);
  localStorage.setItem(CHAT_STORAGE, chat.id);
  nodes = new Map();
  chatView.replaceChildren(welcome);
  welcome.hidden = chat.entries.length > 0;
  for (const entry of chat.entries) {
    const node = make("div");
    nodes.set(entry, node);
    renderEntry(node, chat, entry, entryActions);
    chatView.append(node);
  }
  chatView.scrollTop = chatView.scrollHeight;
  imageInput.refresh();
  approvals.refresh();
  message.value = drafts.get(chat.id) ?? "";
  drafts.delete(chat.id);
  renderControls();
}

/** Legt einen Text nach einem Fehler in seinen Chat zurück, vor das, was dort inzwischen getippt ist. */
function putBackText(chat: Chat, text: string) {
  const join = (typed = "") => [text, typed].filter(Boolean).join("\n\n");
  if (chat === current) message.value = join(message.value);
  else drafts.set(chat.id, join(drafts.get(chat.id)));
}

// --- Chats ---

async function openChat(id: string) {
  const request = ++opening;
  if (id === current.id) return;
  try {
    const chat = chats.get(id) ?? repair(await invoke<Chat>("load_chat", { id }));
    // Während des Ladens kann schon ein anderer Chat gewählt worden sein.
    if (request === opening) showChat(chat);
  } catch (err) {
    note(current, String(err), true);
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
    imageInput.forget(id);
    approvals.clear(id);
    if (id === current.id) showChat(newChat(deleted));
    else renderChatList();
  } catch (err) {
    note(current, String(err), true);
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
    request: { chatId: chat.id, projectPath: chat.projectPath, resumeId: null, worker: null, readOnly: false, ...request },
  });
  if (run.cancelled) await invoke("cancel_agent", { agent: key });
}

const modelFor = (chat: Chat, agentId: string): Model => {
  const chosen = chat.agents.find(({ id }) => id === agentId)?.model ?? DEFAULT_MODEL;
  return models.find(({ id }) => id === chosen.id) ?? chosen;
};

/** Ob es etwas zu senden gibt. Solange ein Bild groß zu sehen ist, gehört die Tastatur ihm. */
function canSend(): boolean {
  if (runs.has(current.id) || document.querySelector("dialog[open]")) return false;
  return Boolean(message.value.trim()) || imageInput.hasImages();
}

async function sendMessage() {
  if (!canSend() || !imageInput.ready()) return;
  const chat = current;
  if (!chat.projectPath) {
    if (!(await chooseProject())) return;
    // Während der Ordnerwahl kann sich der Chat oder die Nachricht geändert haben.
    if (chat !== current || !canSend() || !imageInput.ready()) return;
  }

  const parallel = projectIsBusy(chat);
  const text = message.value.trim();
  const newImages = imageInput.take();
  const images: ImageRef[] = newImages.map(({ id, mimeType }) => ({ id, mimeType }));
  message.value = "";

  const team = chat.agents.length > 1;
  const key = `${chat.id}:lead`;
  const goal = requestText(text);
  const run = beginRun(chat, { mode: team ? "planning" : "solo", goal, images });
  try {
    // Erst speichern, dann eintragen: Der Verlauf lädt die Bilder von dort.
    await saveImages(chat.id, newImages);
    for (const entry of chat.entries) {
      if (entry.kind === "plan" && entry.status === "open") {
        entry.status = "discarded";
        // Wer einen Plan im Chat ändern lässt, meint die Bilder von vorher weiter mit.
        run.images = [...(entry.images ?? []), ...run.images];
        update(chat, entry);
      }
    }
    if (!chat.entries.some(({ kind }) => kind === "user")) chat.title = titleFrom(text);
    add(chat, { kind: "user", text, images });
    if (parallel) note(chat, PARALLEL_NOTE);
    if (chat === current) chatView.scrollTop = chatView.scrollHeight;
    touch(chat);

    run.waiting.add(key);
    const { id, params } = modelFor(chat, chat.agents[0].id);
    const prompt = team ? planningPrompt(goal, chat.agents, images.length > 0) : soloPrompt(goal, parallel);
    await dispatch(chat, run, key, {
      text: chat.leadContext ? `${chat.leadContext}\n\n---\n\n${prompt}` : prompt,
      images,
      model: { id, params },
      resumeId: chat.leadSession,
      readOnly: team,
    });
  } catch (err) {
    putBackText(chat, text);
    imageInput.putBack(chat.id, newImages);
    note(chat, String(err), true);
    endRun(chat);
  }
}

async function cancelRun() {
  const chat = current;
  const run = runs.get(chat.id);
  if (!run) return;
  run.cancelled = true;
  renderControls();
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
  if (runs.has(chat.id) || plan.status !== "open") return;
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
    chat.leadContext = roundReport(plan, outcomes, run.answers);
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
  if (ok) leadFinished(chat, run);
  endRun(chat);
}

function answerAgent(agent: string, requestId: string, answer: Record<string, unknown>) {
  invoke("answer_agent", { agent, requestId, answer }).catch((err) => console.error(err));
}

/** Liest das Terminal für einen Agenten. Er bekommt immer eine Antwort, sonst würde er ewig warten. */
function readTerminal(projectPath: string, lines: number): string | null {
  try {
    return terminalPanel.read(projectPath, lines);
  } catch (err) {
    console.error(err);
    return null;
  }
}

function handleEvent(event: AgentEvent) {
  if (event.type === "exited") {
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
    const working = chat && run?.waiting.has(event.agent) && !run.cancelled;
    if (event.type === "terminal") {
      const text = working ? readTerminal(chat.projectPath, event.lines) : null;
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
      chat.leadSession = event.sessionId;
      chat.leadContext = "";
      scheduleSave(chat);
      break;
    case "text": {
      const answerKey = worker ?? "lead";
      run.answers.set(answerKey, (run.answers.get(answerKey) ?? "") + event.text);
      update(chat, addText(chat.entries, agent, event.text));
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
      if (event.kind === "auth") showKeyPanel(true);
      break;
  }
}

// --- API-Schlüssel und Modelle ---

function showKeyPanel(visible: boolean) {
  keyPanel.hidden = !visible;
  if (visible) keyInput.focus();
}

function setKeyStatus(text: string, isError = false) {
  keyStatus.textContent = text;
  keyStatus.classList.toggle("error", isError);
}

async function saveKey() {
  keySave.disabled = true;
  setKeyStatus("Schlüssel wird geprüft …");
  try {
    const account = await invoke<string>("save_api_key", { key: keyInput.value });
    keyInput.value = "";
    setKeyStatus(account ? `Gespeichert für ${account}` : "Gespeichert");
    showKeyPanel(false);
    message.focus();
    await loadModels();
  } catch (err) {
    setKeyStatus(String(err), true);
  } finally {
    keySave.disabled = runs.size > 0;
  }
}

async function deleteKey() {
  try {
    await invoke("delete_api_key");
    models = [];
    setKeyStatus("Der Schlüssel wurde gelöscht.");
    renderAgents();
  } catch (err) {
    setKeyStatus(String(err), true);
  }
}

async function loadModels() {
  try {
    models = await invoke<Model[]>("list_models");
    modelError = "";
  } catch (err) {
    modelError = String(err);
  }
  renderAgents();
}

// --- Projektordner ---

async function chooseProject(): Promise<boolean> {
  const path = await open({ directory: true, title: "Projektordner wählen" });
  return path ? openProject(path) : false;
}

/** Öffnet einen Ordner als Projekt, nach der Auswahl oder über `codlero .` im Terminal. */
async function openProject(path: string): Promise<boolean> {
  try {
    const project = await invoke<Project>("inspect_project", { path });
    const place = { projectPath: project.path, projectName: project.name };
    localStorage.setItem(PROJECT_STORAGE, project.path);
    if (samePath(current.projectPath, project.path)) return true;
    // Ein Verlauf gehört zu seinem Projekt, ein anderer Ordner beginnt deshalb einen neuen Chat.
    // Ein laufender Auftrag arbeitet im alten Chat weiter.
    if (current.projectPath && (current.entries.length > 0 || runs.has(current.id))) {
      showChat(newChat({ ...place, agents: current.agents }));
    } else {
      Object.assign(current, place);
      renderControls();
    }
    return true;
  } catch (err) {
    note(current, String(err), true);
    return false;
  }
}

// --- Start ---

composer.addEventListener("submit", (event) => {
  event.preventDefault();
  void sendMessage();
});
message.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    void sendMessage();
  }
});
setupSendKeys(composer, message, canSend);
cancelButton.addEventListener("click", () => void cancelRun());
projectButton.addEventListener("click", () => void chooseProject());
welcomeProject.addEventListener("click", async () => {
  if (await chooseProject()) message.focus();
});
element("new-chat").addEventListener("click", () => {
  showChat(newChat(current));
  message.focus();
});
terminalButton.addEventListener("click", () => terminalPanel.toggle());
filesButton.addEventListener("click", toggleFiles);
gitButton.addEventListener("click", toggleGit);
followPanel(terminalRoot, terminalButton, "aria-pressed");
followPanel(filesRoot, filesButton, "aria-pressed");
followPanel(gitRoot, gitButton, "aria-pressed");
followPanel(keyPanel, keyButton, "aria-expanded");
const sidebar = element("sidebar");
setupSidebar(sidebar, element("sidebar-button"));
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
  if (terminalRoot.contains(event.target as Node)) return;
  if (!keyPanel.hidden && !gitRoot.contains(event.target as Node)) showKeyPanel(false);
  else if (!gitRoot.hidden) gitPanel.toggle();
});
keyButton.addEventListener("click", () => showKeyPanel(Boolean(keyPanel.hidden)));
keyPanel.addEventListener("submit", (event) => {
  event.preventDefault();
  void saveKey();
});
keyDelete.addEventListener("click", () => void deleteKey());
element("key-link").addEventListener("click", () => void openUrl(KEY_PAGE));
window.addEventListener("pagehide", () => {
  for (const id of [...saveTimers.keys()]) {
    const chat = chats.get(id);
    if (chat) void saveNow(chat);
  }
});

async function start() {
  await listen<AgentEvent>("agent-event", ({ payload }) => handleEvent(payload));
  summaries = await invoke<ChatSummary[]>("list_chats");

  const lastChat = localStorage.getItem(CHAT_STORAGE);
  const lastProject = localStorage.getItem(PROJECT_STORAGE);
  if (summaries.some(({ id }) => id === lastChat)) {
    await openChat(lastChat!);
  } else if (lastProject) {
    // Der Ordner kann inzwischen verschoben oder gelöscht sein.
    const project = await invoke<Project>("inspect_project", { path: lastProject }).catch(() => null);
    if (project) Object.assign(current, { projectPath: project.path, projectName: project.name });
  }
  renderControls();
  await listenForProjects(openProject).catch((err) => note(current, String(err), true));

  if (await invoke<boolean>("has_api_key")) await loadModels();
  else showKeyPanel(true);
}

start().catch((err) => note(current, String(err), true));
