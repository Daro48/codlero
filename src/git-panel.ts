/// <reference types="vite/client" />
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { samePath } from "./chat.ts";
import "./git-panel.css";
import { desk } from "./git/desk.ts";
import { dateLabel, isSecret, splitPath } from "./git-text.ts";
import { button, make } from "./view.ts";

const sharedIcons = Object.values(import.meta.glob<{
  icon(name: string, size?: number): SVGSVGElement
}>("./ui-icon[s].ts", { eager: true }))[0]

type Overview = {
  isRepo: boolean;
  branch: string | null;
  changes: { kind: string; path: string }[];
  remote: string | null;
  ahead: number | null;
  log: { hash: string; date: string; subject: string }[];
};

type Change = Overview["changes"][number];
type Commit = Overview["log"][number] & { label: string; pending: boolean };

const MAX_FILES = 200;

function changeRow({ kind, path }: Change): HTMLElement {
  const { folder, name } = splitPath(path);
  const item = make("li");
  item.title = path;
  const mark = make("span", "git-kind", kind);
  mark.dataset.kind = kind;
  item.append(make("span", "git-name", name), make("span", "git-folder", folder), mark);
  return item;
}

function commitRow({ hash, date, subject, label, pending }: Commit): HTMLElement {
  const item = make("li");
  item.title = `${hash} ${subject}`;
  const mark = make("span", "git-mark", pending ? "↑" : "✓");
  if (sharedIcons) mark.replaceChildren(sharedIcons.icon(pending ? "arrow-up" : "check"));
  mark.classList.toggle("pending", pending);
  mark.setAttribute("aria-hidden", "true");
  const day = make("span", "git-date", label);
  day.title = date;
  item.append(
    mark,
    make("span", "git-unseen", pending ? "Nur auf deinem PC: " : "Hochgeladen: "),
    make("span", "git-name", subject),
    day,
  );
  return item;
}

export function createGitPanel(
  root: HTMLElement,
  context: { projectPath: () => string; projectBusy: () => boolean },
) {
  let shownPath: string | null = null;
  /** Der zuletzt gelesene Stand von `shownPath`. Fehlt vor dem Laden und nach einem Fehler. */
  let state: Overview | null = null;
  let job: { projectPath: string; label: string } | null = null;
  let editRemote = false;
  let loadError = "";
  let request = 0;
  /** Getippte Commit-Nachrichten der Projekte, die gerade nicht zu sehen sind. */
  const drafts = new Map<string, string>();
  const drawnLists = new WeakMap<HTMLElement, string>();

  // --- Aufbau. Alles bleibt stehen und wird nur gefüllt, damit Fokus, Cursor und Klicks nie verloren gehen. ---

  const branch = make("span", "git-branch");
  const reload = button("", "quiet git-reload", () => void refresh());
  reload.title = "Git-Stand aktualisieren";
  reload.setAttribute("aria-label", "Git-Stand aktualisieren");
  reload.append(make("span", "", "↻"));
  const close = button("×", "quiet close", toggle);
  close.title = "Schließen (Esc)";
  close.setAttribute("aria-label", "Git schließen");
  const head = make("div", "git-head");
  if (sharedIcons) {
    reload.replaceChildren(sharedIcons.icon("refresh-cw"));
    close.replaceChildren(sharedIcons.icon("x"));
  }
  head.append(make("strong", "", "Git"), branch, reload, close);
  const status = make("p", "hint");
  status.setAttribute("role", "status");

  const notice = make("p", "hint");
  const init = button("Git einrichten", "primary", () => {
    void act("Git wird eingerichtet …", "Git ist eingerichtet.", "git_init");
  });

  const openDesk = desk({
    projectPath: context.projectPath,
    projectBusy: () => context.projectBusy() || !!job || !isShown(context.projectPath()),
  }, () => void refresh());
  const manage = button("Status · Diff · Branches · Verlauf", "", () => openDesk());
  const message = make("textarea");
  message.rows = 2;
  message.placeholder = "Was hast du geändert? (Strg+Enter zeigt Vorschau)";
  message.setAttribute("aria-label", "Commit-Nachricht");
  const commit = make("button", "primary", "Index prüfen …");
  commit.type = "submit";
  commit.title = "Indexvorschau (Strg+Enter)";
  const changesTitle = make("span", "git-title");
  const secretWarning = make("p", "hint error");
  const noChanges = make("p", "hint", "Alles gesichert. Neue Änderungen erscheinen hier.");
  const files = make("ul", "git-files");
  const moreFiles = make("p", "hint");
  const commitForm = make("form", "git-section");
  commitForm.append(manage, changesTitle, message, commit, secretWarning, noChanges, files, moreFiles);
  commitForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const projectPath = context.projectPath();
    const text = message.value;
    const done = () => forgetMessage(projectPath, text);
    if (!text.trim()) return message.focus();
    if (isShown(projectPath) && !job && !context.projectBusy()) openDesk(text, done);
  });

  const push = button("Push", "primary", () => {
    void act(
      "Wird gepusht … Beim ersten Mal öffnet sich ein Fenster zum Anmelden.",
      "Deine Commits sind hochgeladen.",
      "git_push",
    );
  });
  const remoteUrl = make("p", "hint path");
  const browse = button("Im Browser öffnen", "link", () => {
    if (state?.remote) void openUrl(state.remote.replace(/\.git$/, ""));
  });
  const change = button("Adresse ändern", "link", () => {
    editRemote = true;
    address.value = state?.remote ?? "";
    draw();
    address.select();
  });
  const remoteLinks = make("div", "row");
  remoteLinks.append(browse, change);
  const upload = make("div", "git-section");
  upload.append(make("span", "git-title", "Hochladen"), remoteUrl, push, remoteLinks);

  const address = make("input");
  address.placeholder = "https://github.com/name/projekt.git";
  address.setAttribute("aria-label", "Adresse des Repositorys");
  address.spellcheck = false;
  const save = make("button", "primary", "Verbinden");
  save.type = "submit";
  const cancel = button("Doch nicht ändern", "link", () => {
    editRemote = false;
    draw();
    change.focus();
  });
  const hosts = make("div", "row");
  hosts.append(
    button("GitHub öffnen", "link", () => void openUrl("https://github.com/new")),
    button("GitLab öffnen", "link", () => void openUrl("https://gitlab.com/projects/new")),
  );
  const addressRow = make("div", "row");
  addressRow.append(address, save);
  const remoteForm = make("form", "git-section");
  remoteForm.append(
    make("span", "git-title", "Mit GitHub oder GitLab verbinden"),
    make("p", "hint", "Leg dort ein leeres Repository an, ohne README, und füge hier seine Adresse ein."),
    hosts,
    addressRow,
    cancel,
  );
  remoteForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const projectPath = context.projectPath();
    const done = () => {
      if (!isShown(projectPath)) return;
      address.value = "";
      editRemote = false;
    };
    void act("Wird verbunden …", "Verbunden. Jetzt kannst du pushen.", "git_set_remote", { url: address.value }, done);
  });

  const legend = make("p", "hint");
  const commits = make("ul", "git-files");
  const history = make("div", "git-section");
  history.append(make("span", "git-title", "Verlauf"), legend, commits);

  const body = make("div", "git-body");
  body.append(notice, init, commitForm, upload, remoteForm, history);
  root.replaceChildren(head, status, body);
  // Damit Strg+Enter auch nach einem Klick auf Text oder Dateien im Panel ankommt.
  root.tabIndex = -1;

  // --- Anzeige ---

  const isShown = (projectPath: string) => shownPath !== null && samePath(projectPath, shownPath);

  function say(text: string, error = false) {
    status.textContent = text;
    status.classList.toggle("error", error);
  }

  function show(node: HTMLElement, text: string) {
    node.textContent = text;
    node.hidden = !text;
  }

  const focusInside = () =>
    root.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
  const canFocus = (node: HTMLElement) =>
    node.isConnected && !node.matches(":disabled") && !node.closest("[hidden]");

  /** Zeichnet eine Liste nur bei neuem Inhalt, sonst gingen Scrollposition und markierter Text verloren. */
  function fill<T>(list: HTMLElement, entries: T[], row: (entry: T) => HTMLElement) {
    list.hidden = entries.length === 0;
    const key = JSON.stringify(entries);
    if (drawnLists.get(list) === key) return;
    drawnLists.set(list, key);
    const top = list.scrollTop;
    list.replaceChildren(...entries.map(row));
    list.scrollTop = top;
  }

  function noticeText(busy: boolean): string {
    if (!shownPath) return "Wähle zuerst einen Projektordner. Dann siehst du hier seine Änderungen.";
    if (!state) return "";
    if (job && !isShown(job.projectPath)) return "In einem anderen Projekt läuft noch eine Git-Aktion. Danach geht es hier weiter.";
    if (state.isRepo) return busy ? "Hier arbeiten gerade Agenten. Commit und Push gehen danach wieder." : "";
    if (busy) return "Hier gibt es noch kein Git. Einrichten kannst du es, sobald die Agenten fertig sind.";
    return "Hier gibt es noch kein Git. Richte es ein, um Änderungen zu sichern und hochzuladen.";
  }

  /** Bringt die Anzeige auf den Stand von `state`, `job`, `editRemote` und den laufenden Aufträgen. */
  function draw() {
    const focused = focusInside();
    const busy = context.projectBusy();
    const locked = busy || job !== null;
    const repo = state?.isRepo ? state : null;
    const connected = Boolean(repo?.remote) && !editRemote;

    show(notice, noticeText(busy));
    init.hidden = !state || state.isRepo;
    init.disabled = locked;
    show(branch, repo ? (repo.branch ?? "kein Branch") : "");
    branch.title = repo?.branch ? `Aktueller Branch: ${repo.branch}` : "Es ist kein Branch ausgecheckt";
    commitForm.hidden = history.hidden = !repo;
    upload.hidden = !repo || !connected;
    remoteForm.hidden = !repo || connected;

    if (repo) {
      drawChanges(repo.changes, locked);
      drawRemote(repo, locked);
      drawHistory(repo);
    }
    // Ein gesperrter oder versteckter Knopf verliert den Fokus. Im Panel bleibt er für die Tastatur erreichbar.
    if (focused && !canFocus(focused)) root.focus({ preventScroll: true });
  }

  function drawChanges(changes: Change[], locked: boolean) {
    changesTitle.textContent = `Änderungen (${changes.length})`;
    commit.disabled = locked;
    const secrets = changes.filter(({ kind, path }) => kind !== "gelöscht" && isSecret(path));
    const names = secrets.map(({ path }) => path).join(", ");
    show(
      secretWarning,
      names && `Achtung, das könnten geheime Daten sein: ${names}. Trag sie in .gitignore ein, bevor du committest.`,
    );
    noChanges.hidden = changes.length > 0;
    fill(files, changes.slice(0, MAX_FILES), changeRow);
    show(moreFiles, changes.length > MAX_FILES ? `und ${changes.length - MAX_FILES} weitere` : "");
  }

  function drawRemote({ remote, branch: current, ahead, log }: Overview, locked: boolean) {
    remoteUrl.textContent = remoteUrl.title = remote ?? "";
    push.textContent = ahead ? `Push (${ahead})` : "Push";
    push.disabled = locked || !current || log.length === 0 || ahead === 0;
    browse.hidden = !remote?.startsWith("https://");
    // Die Adresse lässt sich auch ändern, während Agenten arbeiten.
    change.disabled = save.disabled = job !== null;
    cancel.hidden = !remote;
  }

  function drawHistory({ log, ahead }: Overview) {
    const today = new Date();
    legend.textContent = log.length
      ? "✓ hochgeladen, ↑ nur auf deinem PC"
      : "Noch keine Commits. Dein erster erscheint hier.";
    // Das fertige Datum gehört zum Inhalt, damit aus „heute“ nach Mitternacht „gestern“ wird.
    const entries = log.map((entry, index): Commit => ({
      ...entry,
      label: dateLabel(entry.date, today),
      pending: ahead === null || index < ahead,
    }));
    fill(commits, entries, commitRow);
  }

  // --- Nachrichten je Projekt ---

  const draftKey = (projectPath: string) =>
    [...drafts.keys()].find((other) => samePath(other, projectPath)) ?? projectPath;

  /** Verwirft eine committete Nachricht. Was während des Commits neu getippt wurde, bleibt stehen. */
  function forgetMessage(projectPath: string, text: string) {
    if (isShown(projectPath)) {
      if (message.value === text) message.value = "";
    } else if (drafts.get(draftKey(projectPath)) === text) {
      drafts.delete(draftKey(projectPath));
    }
  }

  function switchTo(projectPath: string) {
    if (shownPath && message.value) drafts.set(shownPath, message.value);
    const key = draftKey(projectPath);
    message.value = drafts.get(key) ?? "";
    drafts.delete(key);
    address.value = "";
    editRemote = false;
    shownPath = projectPath;
    state = null;
    ignoreRequests();
    say(job && isShown(job.projectPath) ? job.label : "");
    for (const node of [body, files, commits]) node.scrollTop = 0;
    draw();
  }

  // --- Lesen und Ausführen ---

  /** Verwirft Antworten, die noch unterwegs sind. */
  function ignoreRequests() {
    request++;
    reload.classList.remove("loading");
  }

  /** Führt eine Aktion aus und zeigt danach den neuen Stand. `done` läuft davor und nur bei Erfolg. */
  async function act(
    label: string,
    success: string,
    command: string,
    args: Record<string, unknown> = {},
    done?: () => void,
  ) {
    if (job) return false;
    const projectPath = context.projectPath();
    // Seit dem letzten Zeichnen kann ein Chat zu arbeiten begonnen haben.
    if (!isShown(projectPath) || (command !== "git_set_remote" && context.projectBusy())) {
      void refresh();
      return false;
    }
    const focused = focusInside();
    job = { projectPath, label };
    ignoreRequests();
    say(label);
    draw();
    let ok = true;
    let result = success;
    try {
      await invoke(command, { projectPath, ...args });
      done?.();
    } catch (err) {
      ok = false;
      result = String(err);
    }
    job = null;
    // Inzwischen kann ein anderes Projekt zu sehen sein, für das die Meldung nicht gilt.
    const name = isShown(projectPath) ? "" : `${splitPath(projectPath.replaceAll("\\", "/")).name}: `;
    say(name + result, !ok);
    await refresh();
    const lost = document.activeElement === document.body || document.activeElement === root;
    if (focused && lost && canFocus(focused)) focused.focus({ preventScroll: true });
    return ok;
  }

  /** Liest den Stand neu, falls das Panel offen ist. */
  async function refresh() {
    if (root.hidden) return;
    const projectPath = context.projectPath();
    if (!isShown(projectPath)) switchTo(projectPath);
    // Während einer Aktion nicht lesen: `git status` kann ihr die Sperre des Index wegnehmen.
    if (!projectPath || (job && isShown(job.projectPath))) return;
    const current = ++request;
    reload.classList.add("loading");
    try {
      const next = await invoke<Overview>("git_overview", { projectPath });
      if (current !== request) return;
      state = next;
      if (loadError && status.textContent === loadError) say("");
      loadError = "";
    } catch (err) {
      if (current !== request) return;
      state = null;
      loadError = String(err);
      say(loadError, true);
    }
    reload.classList.remove("loading");
    draw();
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
    if (event.repeat || job) return;
    const [form, submit] = event.target === address ? [remoteForm, save] : [commitForm, commit];
    if (!form.hidden && !submit.disabled) form.requestSubmit(submit);
  });

  return { refresh, toggle };
}
