import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { button, make } from "./view.ts";

type Overview = {
  isRepo: boolean;
  branch: string | null;
  changes: { kind: string; path: string }[];
  remote: string | null;
  ahead: number | null;
  log: { hash: string; date: string; subject: string }[];
};

const MAX_FILES = 200;
const SECRET_FILE = /(^|\/)(\.env(\.(?!example$|sample$)[^/]+)?|id_(rsa|ed25519)|[^/]+\.(pem|key|pfx))$/i;

export function createGitPanel(
  root: HTMLElement,
  context: { projectPath: () => string; projectBusy: () => boolean },
) {
  const status = make("p", "hint");
  status.setAttribute("role", "status");
  const body = make("div", "git-body");
  const close = button("×", "quiet close", toggle);
  close.title = "Schließen (Esc)";
  close.setAttribute("aria-label", "Git schließen");
  const head = make("div", "git-head");
  head.append(make("strong", "", "Git"), close);
  root.replaceChildren(head, status, body);
  // Damit Strg+Enter auch nach einem Klick auf Text oder Dateien im Panel ankommt.
  root.tabIndex = -1;

  const message = make("textarea");
  message.rows = 2;
  message.placeholder = "Was hast du geändert? (Strg+Enter committet)";
  message.setAttribute("aria-label", "Commit-Nachricht");
  const address = make("input");
  address.placeholder = "https://github.com/name/projekt.git";
  address.setAttribute("aria-label", "Adresse des Repositorys");
  address.spellcheck = false;

  let shownPath = "";
  let working = false;
  let editRemote = false;
  let request = 0;

  function say(text: string, error = false) {
    status.textContent = text;
    status.classList.toggle("error", error);
  }

  /** Führt eine Aktion aus und zeigt danach den neuen Stand. */
  async function act(label: string, success: string, command: string, args: Record<string, unknown> = {}) {
    if (working) return false;
    // Seit dem letzten Zeichnen kann ein Chat zu arbeiten begonnen haben.
    if (command !== "git_set_remote" && context.projectBusy()) {
      void refresh();
      return false;
    }
    const projectPath = context.projectPath();
    working = true;
    for (const node of body.querySelectorAll("button")) node.disabled = true;
    say(label);
    let ok = true;
    try {
      await invoke(command, { projectPath, ...args });
      say(success);
    } catch (err) {
      ok = false;
      say(String(err), true);
    }
    working = false;
    await refresh();
    return ok;
  }

  function remoteForm(current: string | null): HTMLElement {
    const form = make("form", "git-section");
    const save = make("button", "primary", "Verbinden");
    save.type = "submit";
    form.append(
      make("span", "git-title", "Mit GitHub oder GitLab verbinden"),
      make("p", "hint", "Leg dort ein leeres Repository an, ohne README, und füge hier seine Adresse ein."),
    );
    const links = make("div", "row");
    links.append(
      button("GitHub öffnen", "link", () => void openUrl("https://github.com/new")),
      button("GitLab öffnen", "link", () => void openUrl("https://gitlab.com/projects/new")),
    );
    const row = make("div", "row");
    row.append(address, save);
    form.append(links, row);
    if (current) {
      form.append(
        button("Doch nicht ändern", "link", () => {
          editRemote = false;
          void refresh();
        }),
      );
    }
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (await act("Wird verbunden …", "Verbunden. Jetzt kannst du pushen.", "git_set_remote", { url: address.value })) {
        address.value = "";
        editRemote = false;
        void refresh();
      }
    });
    return form;
  }

  function render(state: Overview) {
    const busy = context.projectBusy();
    if (!state.isRepo) {
      const start = button("Git einrichten", "primary", () => void act("Git wird eingerichtet …", "Git ist eingerichtet.", "git_init"));
      start.disabled = busy;
      body.replaceChildren(make("p", "hint", "In diesem Ordner gibt es noch kein Git."), start);
      return;
    }

    // Commit
    const { changes } = state;
    const commitForm = make("form", "git-section");
    const commit = make("button", "primary", "Commit");
    commit.type = "submit";
    commit.title = "Änderungen committen (Strg+Enter)";
    commit.disabled = busy || changes.length === 0;
    const files = make("ul", "git-files");
    for (const { kind, path } of changes.slice(0, MAX_FILES)) {
      const item = make("li");
      item.title = path;
      item.append(make("span", "path", path), make("span", "hint", kind));
      files.append(item);
    }
    commitForm.append(make("span", "git-title", `Änderungen (${changes.length})`), message, commit);
    const secrets = changes.filter(({ kind, path }) => kind !== "gelöscht" && SECRET_FILE.test(path));
    if (secrets.length) {
      const names = secrets.map(({ path }) => path).join(", ");
      commitForm.append(
        make("p", "hint error", `Achtung, das könnten geheime Daten sein: ${names}. Trag sie in .gitignore ein, bevor du committest.`),
      );
    }
    commitForm.append(files);
    if (changes.length > MAX_FILES) {
      commitForm.append(make("p", "hint", `und ${changes.length - MAX_FILES} weitere`));
    }
    commitForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const empty = !message.value.trim();
      if (await act("Wird committet …", "Commit gespeichert.", "git_commit", { message: message.value })) message.value = "";
      else if (empty) message.focus();
    });

    // Push
    let remote: HTMLElement;
    if (!state.remote || editRemote) {
      remote = remoteForm(state.remote);
    } else {
      const url = state.remote;
      remote = make("div", "git-section");
      const push = button(state.ahead ? `Push (${state.ahead})` : "Push", "primary", () =>
        void act("Wird gepusht … Beim ersten Mal öffnet sich ein Fenster zum Anmelden.", "Deine Commits sind hochgeladen.", "git_push"),
      );
      push.disabled = busy || !state.branch || state.log.length === 0 || state.ahead === 0;
      const links = make("div", "row");
      if (url.startsWith("https://")) {
        links.append(button("Im Browser öffnen", "link", () => void openUrl(url.replace(/\.git$/, ""))));
      }
      links.append(
        button("Adresse ändern", "link", () => {
          editRemote = true;
          address.value = url;
          void refresh();
        }),
      );
      const hint = make("p", "hint path", url);
      hint.title = url;
      remote.append(make("span", "git-title", `Hochladen: ${state.branch ?? "kein Branch"}`), hint, push, links);
    }

    // Verlauf
    const history = make("div", "git-section");
    const list = make("ul", "git-files");
    state.log.forEach(({ hash, date, subject }, index) => {
      const item = make("li");
      item.title = `${hash} ${subject}`;
      const pending = state.ahead === null || index < state.ahead;
      item.append(make("span", "path", `${pending ? "○" : "●"} ${subject}`), make("span", "hint", date));
      list.append(item);
    });
    history.append(
      make("span", "git-title", "Verlauf"),
      make("p", "hint", state.log.length ? "● hochgeladen, ○ nur auf deinem PC" : "Noch keine Commits."),
      list,
    );

    const parts = [commitForm, remote, history];
    if (busy) parts.unshift(make("p", "hint", "Hier arbeiten gerade Agenten. Commit und Push gehen danach wieder."));
    body.replaceChildren(...parts);
  }

  /** Liest den Stand neu, falls das Panel offen ist. */
  async function refresh() {
    if (root.hidden || working) return;
    const projectPath = context.projectPath();
    if (projectPath !== shownPath) {
      shownPath = projectPath;
      editRemote = false;
      message.value = address.value = "";
      say("");
      body.replaceChildren();
    }
    if (!projectPath) {
      body.replaceChildren(make("p", "hint", "Wähle zuerst einen Projektordner."));
      return;
    }
    const current = ++request;
    try {
      const state = await invoke<Overview>("git_overview", { projectPath });
      if (current !== request || working) return;
      // Beim Neuzeichnen verliert ein Eingabefeld sonst den Fokus.
      const focused = [message, address].find((field) => field === document.activeElement);
      render(state);
      focused?.focus();
    } catch (err) {
      if (current !== request) return;
      body.replaceChildren();
      say(String(err), true);
    }
  }

  function toggle() {
    root.hidden = !root.hidden;
    void refresh();
  }

  root.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || !event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;
    if (event.isComposing || event.defaultPrevented) return;
    // Auch beim Halten der Taste, sonst löst sie einen Knopf mit Fokus aus, etwa Push.
    event.preventDefault();
    if (event.repeat || working) return;
    const { form } = event.target === address ? address : message;
    const submit = form?.querySelector<HTMLButtonElement>("button[type=submit]");
    // Ohne Git hängt das Formular nicht mehr im Panel.
    if (form?.isConnected && submit && !submit.disabled) form.requestSubmit(submit);
  });

  return { refresh, toggle };
}
