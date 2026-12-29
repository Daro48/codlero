import type { createApprovals } from "./approvals.ts";
import { createImageInput } from "./images.ts";
import type { Chat, Entry } from "./types.ts";

/** Ein Bereich mit einem Chat: Verlauf, Anfragen der Agenten und Eingabefeld. Mehrere stehen nebeneinander. */
export type Pane = ReturnType<typeof createPane>;

/** Baut einen Bereich aus der Vorlage in index.html. Eingehängt und gefüllt wird er in main.ts. */
export function createPane(chat: Chat, approvals: ReturnType<typeof createApprovals>) {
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

  const pane = {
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
  return pane;
}
