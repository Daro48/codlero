import { windowStorage as localStorage } from "./window-storage.ts";
import { createResizer } from "./ui-resize.ts";
import "./ide-layout.css";

export const byId = (id: string) => document.getElementById(id)!;

export function setupIdeLayout(signal: AbortSignal, hasEditor: boolean,
  search: { open(replace?: boolean): void } | undefined, hasProblems: boolean,
  closeSide: () => void, toggleTerminal: () => void) {
  const rail = byId("ide-activity");
  const files = byId("files-button");
  const git = byId("git-button");
  const searchButton = byId("ide-search-button");
  rail.prepend(files);
  searchButton.after(git, byId("sidebar-button"));
  files.setAttribute("aria-label", "Explorer");
  git.setAttribute("aria-label", "Git");

  const editor = byId("ide-editor");
  const chats = byId("ide-chats");
  const stage = byId("ide-stage");
  const panes = byId("panes");
  const jumps = document.createElement("nav");
  jumps.id = "ide-chat-jumps";
  jumps.setAttribute("aria-label", "Zu einem offenen Chat springen");
  byId("ide-status").prepend(jumps);

  function updateJumps() {
    const rows = panes.querySelectorAll<HTMLElement>(":scope > .pane");
    jumps.hidden = rows.length < 2 || panes.scrollHeight <= panes.clientHeight + 1;
    if (jumps.hidden) return;
    if (jumps.childElementCount !== rows.length) {
      jumps.replaceChildren(...Array.from(rows, (_, i) => {
        const button = document.createElement("button");
        button.className = "quiet";
        button.textContent = String(i + 1);
        button.title = "Chat " + (i + 1);
        button.setAttribute("aria-label", button.title);
        button.onclick = () => {
          const pane = panes.children[i];
          pane?.scrollIntoView({ block: "start", inline: "nearest" });
          pane?.querySelector<HTMLElement>(".message-input")?.focus({ preventScroll: true });
        };
        return button;
      }));
    }
    rows.forEach((pane, i) => jumps.children[i].setAttribute("aria-current",
      String(pane.classList.contains("pane-active"))));
  }
  const sizeObserver = new ResizeObserver(() => {
    updateJumps();
    if (!jumps.hidden) panes.querySelector(".pane-active")?.scrollIntoView({ block: "nearest" });
  });
  sizeObserver.observe(panes);
  // Nur direkte Kinder beobachten, unabhängig von der Anzahl an Nachrichten.
  const paneObserver = new MutationObserver(records => {
    if (records.some(r => r.type === "childList")) observePanes();
    updateJumps();
  });
  function observePanes() {
    paneObserver.disconnect();
    paneObserver.observe(panes, { childList: true });
    for (const pane of Array.from(panes.children)) {
      paneObserver.observe(pane, { attributeFilter: ["class"] });
    }
  }
  observePanes();
  signal.addEventListener("abort", () => {
    sizeObserver.disconnect();
    paneObserver.disconnect();
    jumps.remove();
  });
  const bottom = byId("ide-bottom");
  const terminal = byId("terminal-panel");
  const problemsButton = byId("ide-problems-button");
  const searchRoot = byId("ide-search");
  const editorButton = byId("ide-focus-editor");
  const chatsButton = byId("ide-focus-chats");
  editorButton.hidden = chatsButton.hidden = !hasEditor;
  searchButton.hidden = !search;
  problemsButton.hidden = !hasProblems;
  byId("ide-status").hidden = !hasEditor && !hasProblems;
  byId("ide-errors").hidden = !hasProblems;
  if (hasEditor) chats.append(createResizer(chats, { edge: "left", name: "ide-chats", label: "Chatbreite" }));
  if (search) searchRoot.append(createResizer(searchRoot, { edge: "left", name: "ide-search", label: "Suchbreite" }));
  if (hasProblems) bottom.append(createResizer(bottom, { edge: "top", name: "ide-problems", label: "Problemhöhe" }));

  type Mode = "editor" | "chats" | "";
  let mode: Mode = "";
  const sidebar = byId("sidebar");
  let restoreSidebar = false;
  const compact = () => window.innerWidth <= 760;
  function dismissSidebar() {
    if (compact()) sidebar.hidden = true;
  }
  byId("sidebar-button").addEventListener("click", () => { restoreSidebar = false; }, { signal });
  function focus(next: Mode) {
    if (!mode && next) {
      restoreSidebar = !sidebar.hidden;
      sidebar.hidden = true;
    } else if (!next && restoreSidebar) {
      sidebar.hidden = false;
      restoreSidebar = false;
    }
    mode = next;
    if (mode) document.body.dataset.focus = mode;
    else delete document.body.dataset.focus;
    if (mode !== "editor") chats.hidden = false;
    editor.hidden = !hasEditor || mode === "chats";
    if (mode === "editor") chats.hidden = true;
    for (const [button, panel, label] of [[editorButton, editor, "Editor"], [chatsButton, chats, "Chats"]] as const) {
      button.setAttribute("aria-pressed", String(panel.hidden));
      button.title = label + (panel.hidden ? " einblenden" : " ausblenden");
      button.setAttribute("aria-label", button.title);
    }
  }
  focus("");
  editorButton.addEventListener("click", () => focus(editor.hidden ? "" : "chats"), { signal });
  chatsButton.addEventListener("click", () => focus(chats.hidden ? "" : "editor"), { signal });

  function showSearch(visible: boolean, replace = false) {
    searchRoot.hidden = !visible;
    searchButton.setAttribute("aria-pressed", String(visible));
    if (visible) {
      dismissSidebar();
      closeSide();
      search?.open(replace);
    }
  }
  showSearch(false);
  searchButton.addEventListener("click", () => showSearch(Boolean(searchRoot.hidden)), { signal });
  for (const button of [files, git]) button.addEventListener("click", () => {
    dismissSidebar();
    showSearch(false);
  }, { signal });
  byId("sidebar-button").addEventListener("click", () => {
    if (!compact()) return;
    closeSide();
    showSearch(false);
  }, { signal });

  function problems(visible: boolean) {
    if (hasProblems) localStorage.setItem("codlero.ide.problems", String(visible));
    bottom.hidden = !visible;
    byId("ide-problems").hidden = !visible;
    problemsButton.setAttribute("aria-pressed", String(visible));
    if (visible && !terminal.hidden) toggleTerminal();
  }
  problems(hasProblems && localStorage.getItem("codlero.ide.problems") === "true");
  problemsButton.addEventListener("click", () => problems(Boolean(bottom.hidden)), { signal });
  const observer = new MutationObserver(() => {
    if (!terminal.hidden) problems(false);
  });
  observer.observe(terminal, { attributes: true, attributeFilter: ["hidden"] });
  signal.addEventListener("abort", () => observer.disconnect());

  return {
    search: (replace: boolean) => showSearch(true, replace),
    revealEditor() {
      if (!hasEditor) return;
      if (mode === "chats") focus("");
      dismissSidebar();
      if (innerWidth <= 1180) {
        closeSide();
        showSearch(false);
      }
      if (stage.clientWidth < 620) focus("editor");
    },
    revealChats() {
      if (mode === "editor") focus("");
      dismissSidebar();
    },
  };
}
