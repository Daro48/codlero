import { askChats, leadMode } from "./plan.ts";
import { contextMenu } from "./context-sources.ts";
import "./context-sources.css";
import type { createApprovals } from "./approvals.ts";
import { createImageInput } from "./images.ts";
import type { Chat, Entry } from "./types.ts";

/** Ein Bereich mit einem Chat: Verlauf, Anfragen der Agenten und Eingabefeld. Mehrere stehen nebeneinander. */
export type Pane = ReturnType<typeof createPane>;

/** Baut einen Bereich aus der Vorlage in index.html. Eingehängt und gefüllt wird er in main.ts. */
export function createPane(chat: Chat, approvals: ReturnType<typeof createApprovals>, save: (chat: Chat) => void = () => {}) {
  const template = document.getElementById("pane-template") as HTMLTemplateElement;
  const root = template.content.firstElementChild!.cloneNode(true) as HTMLElement;

  function part<T extends HTMLElement>(selector: string): T {
    const found = root.querySelector<T>(selector);
    if (!found) throw new Error(`Im Chatbereich fehlt ${selector}`);
    return found;
  }

  const chatId = (): string => pane.chat.id;
  const message = part<HTMLTextAreaElement>(".message-input");
  const images = createImageInput(
    {
      message,
      previews: part(".image-previews"),
      hint: part(".image-hint"),
      addButton: part<HTMLButtonElement>(".image-add"),
      picker: part<HTMLInputElement>(".image-picker"),
      dropArea: root,
      dropMark: part(".image-drop"),
    },
    { chatId },
  );
  const detachApprovals = approvals.attach(part(".approvals"), message, chatId);

  const ask = document.createElement("button");
  ask.type = "button";
  ask.className = "ask-toggle";
  ask.textContent = "Ask";
  part(".agents").after(ask);
  const refreshContext = contextMenu(ask, () => ({
    chat: pane.chat, mode: leadMode(askChats.has(chatId()), pane.chat.agents.length),
  }), save);
  function renderAsk(busy: boolean) {
    refreshContext(busy);
    const enabled = askChats.has(chatId());
    ask.disabled = busy;
    ask.setAttribute("aria-pressed", String(enabled));
    ask.title = enabled ? "Ask aktiv – Projekt durchsuchen und Fragen beantworten. Zum Arbeiten ausschalten."
      : "Ask einschalten – Projekt durchsuchen und Fragen beantworten, ohne Änderungen";
    message.placeholder = enabled ? "Zum Projekt fragen – ohne Änderungen" : "Nachricht schreiben …";
  }
  ask.onclick = () => {
    if (askChats.has(chatId())) askChats.delete(chatId());
    else askChats.add(chatId());
    renderAsk(false);
  };

  const pane = {
    renderAsk,
    chat,
    /** Was vom Verlauf gerade gezeichnet ist. */
    nodes: new Map<Entry, HTMLElement>(),
    root,
    head: part(".pane-head"),
    title: part(".pane-title"),
    closeButton: part<HTMLButtonElement>(".pane-close"),
    view: part(".chat-view"),
    welcome: part(".welcome"),
    projectStep: part(".project-step"),
    projectHint: part(".project-hint"),
    projectButton: part<HTMLButtonElement>(".welcome-project"),
    composer: part<HTMLFormElement>(".composer"),
    message,
    agentBar: part(".agents"),
    sendButton: part<HTMLButtonElement>(".composer-send"),
    cancelButton: part<HTMLButtonElement>(".composer-cancel"),
    images,
    remove() {
      images.detach();
      detachApprovals();
      root.remove();
    },
  };
  message.placeholder = "Nachricht schreiben …";
  renderAsk(false);
  message.title = "Enter sendet, Umschalt+Enter fügt eine neue Zeile ein";
  message.setAttribute("aria-description", message.title);
  pane.cancelButton.textContent = "Stoppen";
  pane.title.id = `chat-title-${crypto.randomUUID()}`;
  pane.view.setAttribute("aria-labelledby", pane.title.id);
  return pane;
}
