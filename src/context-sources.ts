import { labels, sourcesFor } from "./chat-context.ts";
import type { Chat, LeadMode } from "./types.ts";

import type { Pane } from "./pane.ts";

type TerminalModule = {
  cleanTerminal(raw: string): string;
  createTerminalBridge(target: Window, current: () => Pane, available: (id: string) => boolean,
    activate: (id: string) => void, enabled: (id: string) => boolean): {
      refresh(): void;
      hasDraft(pane: Pane): boolean;
      blocksFallback(pane: Pane): boolean;
      consume(pane: Pane, question: string): string;
    };
};

// Vite liefert ohne Terminalerweiterung eine leere Modulliste.
export const terminalContext = import.meta.glob<TerminalModule>("./ask-terminal-context.ts", {
  eager: true,
})["./ask-terminal-context.ts"] as TerminalModule | undefined;

export function contextMenu(anchor: HTMLElement, state: () => { chat: Chat; mode: LeadMode }, save: (chat: Chat) => void) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "context-toggle";
  button.textContent = "Kontext";
  const panel = document.createElement("section");
  panel.className = "context-sources";
  panel.popover = "auto";
  button.popoverTargetElement = panel;
  anchor.after(button, panel);
  let busy = false;

  function draw() {
    const { chat, mode } = state();
    const enabled = new Set(sourcesFor(chat, mode));
    const title = document.createElement("strong");
    title.textContent = "Kontext für " + ({ ask: "Ask", planning: "Plan", solo: "Agent" })[mode];
    panel.replaceChildren(title);
    for (const [key, name] of Object.entries(labels)) {
      if (key === "images" && mode === "solo") continue;
      if (key === "terminal" && !terminalContext) continue;
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.dataset.source = key;
      input.type = "checkbox";
      input.disabled = busy || (key === "open" && !enabled.has("editor"));
      input.checked = enabled.has(key) && (key !== "open" || enabled.has("editor"));
      input.onchange = () => {
        if (input.checked) enabled.add(key);
        else enabled.delete(key);
        (chat.contextOptions ??= {})[mode] = [...enabled];
        if (key !== "terminal") save(chat);
        draw();
        panel.querySelector<HTMLInputElement>(`input[data-source="${key}"]`)?.focus();
      };
      label.append(input, name);
      panel.append(label);
    }
    const hint = document.createElement("p");
    hint.textContent = "Aktuelle Anhänge werden immer gesendet. " +
      (terminalContext ? "Terminal einmalig per Auswahl oder bei direktem Bezug. " : "") +
      "Änderungen betreffen den mitgesendeten Kontext. Projekt-Lesewerkzeuge bleiben verfügbar.";
    panel.append(hint);
    const last = chat.entries.findLast(entry => entry.kind === "user" && entry.mode === mode);
    if (last?.kind === "user" && last.sources) {
      const heading = document.createElement("strong");
      heading.textContent = "Zuletzt gesendet";
      const list = document.createElement("ul");
      for (const source of last.sources) {
        const item = document.createElement("li");
        item.textContent = source;
        list.append(item);
      }
      panel.append(heading, list);
    }
  }
  panel.addEventListener("beforetoggle", event => {
    if ((event as ToggleEvent).newState === "open") draw();
  });
  return (running: boolean) => {
    busy = running;
    if (panel.matches(":popover-open")) draw();
  };
}
