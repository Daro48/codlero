import { createDialog } from "./ui-dialogs.ts";
import { notify } from "./ui-notifications.ts";

export type State = "unknown" | "pending" | "stored" | "empty" | "signed-in" | "signed-out" | "error";

export function cursorStatus(stored: boolean): [State, string] {
  return stored ? ["stored", "Schlüssel gespeichert."] : ["empty", "Kein Schlüssel gespeichert."];
}

export function codexResult(login: boolean, ok: boolean, message: string): [State, string] {
  // Der Hilfsprozess liefert hier ausschließlich vorgegebene Hinweise.
  if (!ok) return ["error", message || (login ? "Anmeldung fehlgeschlagen." : "Abmeldung fehlgeschlagen.")];
  return login ? ["signed-in", message || "Angemeldet."] : ["signed-out", message || "Abgemeldet."];
}

export function accountStatus(node: HTMLElement, state: State, text: string) {
  node.dataset.state = state;
  node.classList.toggle("error", state === "error");
  node.textContent = text;
  if (node.closest("[hidden]") && !["unknown", "pending", "stored", "empty"].includes(state)) {
    notify(text, state === "error");
  }
}

export function setupSettings(panel: HTMLFormElement, trigger: HTMLButtonElement) {
  const login = panel.querySelector("#codex-login")!;
  const logout = panel.querySelector("#codex-logout")!;
  const status = panel.querySelector<HTMLElement>("#codex-status")!;
  const label = panel.querySelector("label[for=key-input]")!;
  const hint = document.createElement("p");
  hint.className = "hint";
  hint.textContent = status.textContent;
  const warning = logout.nextElementSibling!;
  const cursor = document.createElement("section");
  cursor.dataset.testid = "settings-cursor";
  const codex = document.createElement("section");
  codex.dataset.testid = "settings-codex";
  const actions = document.createElement("div");
  actions.className = "row";
  const heading = document.createElement("h3");
  heading.textContent = "ChatGPT (Codex)";
  const cursorTitle = document.createElement("h3");
  cursorTitle.textContent = "Cursor";
  warning.id = "settings-logout-warning";
  logout.setAttribute("aria-describedby", warning.id);
  actions.append(login, logout);
  codex.append(heading, hint, actions, warning, status);
  cursor.append(cursorTitle, ...panel.children);
  const input = cursor.querySelector("#key-input")!;
  const storageHint = label.nextElementSibling!;
  storageHint.id = "settings-storage-hint";
  input.setAttribute("aria-describedby", storageHint.id);
  panel.append(codex, cursor);
  accountStatus(status, "unknown", "Anmeldestatus noch nicht geprüft.");
  return createDialog(panel, trigger, "KI-Konten");
}

export function projectInfo(button: HTMLButtonElement, label: HTMLElement, name: string, path: string, busy: boolean) {
  button.dataset.testid = "settings-project";
  label.textContent = name || path.split(/[\\/]/).filter(Boolean).at(-1) || "Projektordner wählen";
  const tip = busy ? "Während eines Auftrags ist kein Wechsel möglich." :
    path ? "Projektordner wechseln" : "Arbeitsordner für die Agenten wählen";
  button.title = [path, tip].filter(Boolean).join("\n");
  button.setAttribute("aria-label", [label.textContent, tip].join(" – "));
  button.setAttribute("aria-description", path);
}
