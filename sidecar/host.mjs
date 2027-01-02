// @ts-check
import { askInstructions, projectTools } from "./ask-reader.mjs";
import { createRequests, restrictedModel } from "./ai-requests.mjs";
import { randomUUID } from "node:crypto";
import { loginChatGPT, logoutChatGPT, runCodex } from "./codex.mjs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { describeError } from "./errors.mjs";
import { GIT_REJECTION, changesHistory } from "./git-guard.mjs";
import { createBoard } from "./team.mjs";
import { createTerminalTools } from "./terminal-tool.mjs";

/**
 * @typedef {{ id: string, ask?: boolean, params?: { id: string, value: string }[] }} Model
 * @typedef {{
 *   agent: string, cwd: string, apiKey: string, model: Model, text: string,
 *   images?: { data: string, mimeType: string }[],
 *   resumeId?: string | null, readOnly?: boolean, ask?: boolean, once?: boolean,
 *   project?: string, title?: string, task?: string,
 * }} SendCommand `project`, `title` und `task` sehen die anderen Agenten im selben Projekt.
 * @typedef {{ agent: any, cwd: string, config: string }} Session
 * @typedef {{ run: any, cancelled: boolean, over: AbortController }} Turn `over` meldet, dass der Auftrag vorbei ist.
 * @typedef {{
 *   claim: (path: string, how: { whole: boolean, shared: boolean }) => string,
 *   changed: (path: string) => void,
 *   over: () => AbortSignal | undefined,
 *   queues: Map<string, Promise<unknown>>,
 * }} Shared Was sich alle Agenten beim Ändern von Dateien teilen.
 * @typedef {{ kind: "approved" } | { kind: "rejected", reason: string }} Decision
 * @typedef {(request: Record<string, any>, signal?: AbortSignal) => Promise<Decision>} Approve
 */

/** Eigene Werkzeuge wie das für das Terminal gehören zur Gruppe `mcp`. */
const READ_ONLY_TOOLS = ["read", "grep", "glob", "ls", "mcp"];

/**
 * Das SDK (Stand 1.7.0) fragt vor Befehlen und vor dem Löschen, aber nicht, bevor es eine Datei im
 * Projekt schreibt. Deshalb fehlt hier alles, was selbst schreibt: `edit`, `applyAgentDiff`,
 * `generateImage` und `task`, dessen Unteragenten ihre eigenen Schreibwerkzeuge mitbringen.
 * Geschrieben wird nur über `createEditTools`. Die Liste nennt, was erlaubt ist, damit nach einem
 * Update des SDK kein neues Werkzeug ungefragt schreibt.
 */
const WORK_TOOLS = [
  ...READ_ONLY_TOOLS,
  "shell",
  "delete",
  "await",
  "readLints",
  "semSearch",
  "webSearch",
  "webFetch",
  "updateTodos",
  "readTodos",
];

/** Vorgänge, die sich dem Nutzer verständlich zeigen lassen. Alles andere wird abgelehnt. */
const APPROVAL_KINDS = ["shell", "write", "delete", "read", "mcp"];
const MAX_DIFF_LENGTH = 200000;
const DIFF_CONTEXT = 3;
/** Darüber wäre der genaue Vergleich zu langsam. */
const MAX_DIFF_CELLS = 4_000_000;

// --- Dateien ändern ---

/**
 * Vergleicht zwei Texte zeilenweise, im selben Format wie das SDK: "+ neu", "- alt", "  gleich"
 * und "..." zwischen weit entfernten Stellen.
 *
 * @param {string} before
 * @param {string} after
 */
export function diffOf(before, after) {
  const a = before.split("\n");
  const b = after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  // common[i][j]: Länge der längsten gemeinsamen Zeilenfolge ab Zeile i und j im geänderten Teil.
  const rows = endA - start;
  const columns = endB - start;
  /** @type {Uint32Array[]} */
  const common = [];
  if (rows * columns <= MAX_DIFF_CELLS) {
    for (let i = rows; i >= 0; i--) {
      common[i] = new Uint32Array(columns + 1);
      for (let j = columns - 1; i < rows && j >= 0; j--) {
        const same = a[start + i] === b[start + j];
        common[i][j] = same ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
      }
    }
  }

  const lines = a.slice(0, start).map((line) => `  ${line}`);
  let i = 0;
  let j = 0;
  while (i < rows || j < columns) {
    if (common.length && i < rows && j < columns && a[start + i] === b[start + j]) {
      lines.push(`  ${a[start + i]}`);
      i++;
      j++;
    } else if (i < rows && (j === columns || !common.length || common[i + 1][j] >= common[i][j + 1])) {
      lines.push(`- ${a[start + i++]}`);
    } else {
      lines.push(`+ ${b[start + j++]}`);
    }
  }
  lines.push(...a.slice(endA).map((line) => `  ${line}`));

  const near = new Set();
  lines.forEach((line, index) => {
    if (line.startsWith("  ")) return;
    for (let k = index - DIFF_CONTEXT; k <= index + DIFF_CONTEXT; k++) near.add(k);
  });
  /** @type {string[]} */
  const shown = [];
  let previous = -1;
  lines.forEach((line, index) => {
    if (!near.has(index)) return;
    if (shown.length && index > previous + 1) shown.push("...");
    shown.push(line);
    previous = index;
  });
  return shown.join("\n");
}

/**
 * Der Inhalt einer Textdatei. `null` heißt, es gibt sie nicht.
 * @param {string} path
 */
async function readText(path) {
  let data;
  try {
    data = await readFile(path);
  } catch (err) {
    if (/** @type {any} */ (err).code === "ENOENT") return null;
    throw err;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
  } catch {
    throw new Error("Die Datei ist kein Text in UTF-8 und lässt sich mit diesem Werkzeug nicht ändern.");
  }
}

/**
 * Behält Windows-Zeilenenden bei, denn der Agent schreibt meist nur \n.
 * @param {string | null} before
 * @param {string} text
 */
function withLineEndings(before, text) {
  const windows = before?.includes("\r\n") && !/(?<!\r)\n/.test(before);
  return windows ? text.replace(/\r?\n/g, "\r\n") : text;
}

/** @param {unknown} value @param {string} name */
function textArgument(value, name) {
  if (typeof value !== "string") throw new Error(`${name} fehlt oder ist kein Text.`);
  return value;
}

/**
 * Wartet, bis eine fremde Änderung fertig ist, aber nicht länger als der eigene Auftrag dauert.
 * @param {Promise<unknown>} other
 * @param {AbortSignal} signal
 */
function waitFor(other, signal) {
  return new Promise((done, fail) => {
    const stop = () => fail(new Error("Der Auftrag wurde beendet, bevor die Datei frei war."));
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    void other.then(done, done).finally(() => signal.removeEventListener("abort", stop));
  });
}

/**
 * Werkzeuge, mit denen der Agent Dateien anlegt und ändert. Sie schreiben erst, wenn `approve`
 * zustimmt. Fehler gibt das SDK als Text an den Agenten weiter.
 *
 * @param {string} cwd
 * @param {Approve} approve
 * @param {Shared} shared
 */
function createEditTools(cwd, approve, { claim, changed, over, queues }) {
  /**
   * @param {unknown} name
   * @param {AbortSignal | undefined} signal
   * @param {{ whole?: boolean, shared?: boolean }} how `whole` ersetzt den ganzen Inhalt.
   * @param {(before: string | null) => string} edit
   */
  function change(name, signal, { whole = false, shared = false }, edit) {
    if (!textArgument(name, "path").trim()) throw new Error("path ist leer.");
    const path = resolve(cwd, String(name));
    const work = async () => {
      const before = await readText(path);
      const after = edit(before);
      if (after === before) return "Die Datei hat schon diesen Inhalt.";

      const isNewFile = before === null;
      const busy = claim(path, { whole: whole && !isNewFile, shared });
      const way = relative(cwd, path);
      const outside = /^\.\.([\\/]|$)/.test(way) || isAbsolute(way);
      const reason = outside ? "Die Datei liegt außerhalb des Projektordners." : busy;
      const request = {
        kind: "write",
        path,
        isNewFile,
        diff: isNewFile ? after : diffOf(before, after),
        ...(reason ? { reason } : {}),
      };
      const decision = await approve(request, signal);
      if (decision.kind !== "approved") throw new Error(decision.reason);

      // Erlaubt ist nur, was der Nutzer gesehen hat.
      if ((await readText(path)) !== before) {
        throw new Error("Die Datei wurde während der Nachfrage geändert. Lies sie neu und versuche es noch einmal.");
      }
      signal?.throwIfAborted();
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, after);
      changed(path);
      return isNewFile ? `${path} wurde angelegt.` : `${path} wurde geändert.`;
    };
    // Windows unterscheidet in Pfaden keine Groß- und Kleinschreibung.
    const key = path.toLowerCase();
    const previous = queues.get(key) ?? Promise.resolve();
    const signals = [signal, over()].filter((one) => one !== undefined);
    const result = waitFor(previous, AbortSignal.any(signals)).then(work);
    const settled = Promise.allSettled([previous, result]).then(() => {
      if (queues.get(key) === settled) queues.delete(key);
    });
    queues.set(key, settled);
    return result;
  }

  const path = { type: "string", description: "Pfad der Datei, relativ zum Projektordner oder absolut" };
  const annotations = { readOnlyHint: false, destructiveHint: true };
  return {
    edit_file: {
      description:
        "Ersetzt eine Textstelle in einer vorhandenen Datei. Benutze für alle Änderungen an Dateien edit_file und write_file statt Befehlen im Terminal. Der Nutzer sieht jede Änderung vorher und muss sie erlauben.",
      inputSchema: {
        type: "object",
        properties: {
          path,
          old_text: {
            type: "string",
            description: "Die bisherige Stelle, Zeichen für Zeichen wie in der Datei und lang genug, um eindeutig zu sein",
          },
          new_text: { type: "string", description: "Was stattdessen dort stehen soll" },
          replace_all: { type: "boolean", description: "Alle Vorkommen ersetzen statt genau eins" },
          shared: {
            type: "boolean",
            description: "Nur setzen, wenn das Werkzeug gemeldet hat, dass auch ein anderer Agent an der Datei arbeitet, und die Änderung trotzdem jetzt nötig ist",
          },
        },
        required: ["path", "old_text", "new_text"],
      },
      annotations,
      /** @param {Record<string, unknown>} args @param {{ signal?: AbortSignal }} [context] */
      execute: async (args, context) =>
        change(args.path, context?.signal, { shared: args.shared === true }, (before) => {
          if (before === null) throw new Error("Die Datei gibt es nicht. Lege sie mit write_file an.");
          const oldText = withLineEndings(before, textArgument(args.old_text, "old_text"));
          const newText = withLineEndings(before, textArgument(args.new_text, "new_text"));
          if (!oldText) throw new Error("old_text ist leer.");
          const parts = before.split(oldText);
          if (parts.length === 1) throw new Error("old_text kommt in der Datei nicht vor. Lies sie noch einmal.");
          if (parts.length > 2 && args.replace_all !== true) {
            throw new Error(`old_text kommt ${parts.length - 1} Mal vor. Nimm mehr Text dazu oder setze replace_all.`);
          }
          return parts.join(newText);
        }),
    },
    write_file: {
      description:
        "Legt eine Datei an oder ersetzt ihren ganzen Inhalt. Für kleine Änderungen an vorhandenen Dateien ist edit_file besser. Der Nutzer sieht den Inhalt vorher und muss ihn erlauben.",
      inputSchema: {
        type: "object",
        properties: { path, content: { type: "string", description: "Der vollständige neue Inhalt" } },
        required: ["path", "content"],
      },
      annotations,
      /** @param {Record<string, unknown>} args @param {{ signal?: AbortSignal }} [context] */
      execute: async (args, context) =>
        change(args.path, context?.signal, { whole: true }, (before) =>
          withLineEndings(before, textArgument(args.content, "content")),
        ),
    },
  };
}

// --- Sitzungen ---

/**
 * Verwaltet Agenten-Sitzungen. Jeder Agent hat einen eindeutigen Namen (`agent`),
 * mehrere dürfen gleichzeitig laufen.
 *
 * @param {{ sdk: Record<string, any>, emit: (event: Record<string, unknown>) => void, runCodex?: typeof runCodex }} deps
 */
export function createHost({ sdk, emit, runCodex: runOpenAI = runCodex }) {
  /** @type {Map<string, Session>} */
  const sessions = new Map();
  const requests = createRequests({ sdk, emit, runCodex: runOpenAI });
  /** @type {Map<string, Turn>} */
  const active = new Map();
  /**
   * Offene Anfragen an den Nutzer nach ihrer requestId.
   * @type {Map<string, { agent: string, settle: (answer: unknown) => void, withdraw: () => void }>}
   */
  const pending = new Map();
  /**
   * Laufende Entscheidungen über Vorgänge des SDK.
   * @type {Map<string, Promise<Decision>>}
   */
  const deciding = new Map();
  const board = createBoard({ emit });
  /**
   * Änderungen an derselben Datei laufen nacheinander, auch aus verschiedenen Chats. Sonst überholt
   * eine die andere, während sie auf die Erlaubnis wartet.
   * @type {Map<string, Promise<unknown>>}
   */
  const queues = new Map();

  /**
   * Fragt den Nutzer und wartet beliebig lange auf seine Antwort. `undefined` heißt, die Anfrage
   * wurde hinfällig, weil der Auftrag abgebrochen oder beendet wurde.
   *
   * @param {string} agent
   * @param {{ type: string, [key: string]: unknown }} event
   * @param {AbortSignal} [signal]
   * @returns {Promise<unknown>}
   */
  function ask(agent, event, signal) {
    const turn = active.get(agent);
    if (!turn || turn.cancelled || signal?.aborted) return Promise.resolve(undefined);
    const requestId = randomUUID();
    return new Promise((done) => {
      /** @param {unknown} answer */
      const settle = (answer) => {
        pending.delete(requestId);
        signal?.removeEventListener("abort", withdraw);
        done(answer);
      };
      const withdraw = () => {
        settle(undefined);
        emit({ type: "withdrawn", agent, requestId });
      };
      pending.set(requestId, { agent, settle, withdraw });
      signal?.addEventListener("abort", withdraw, { once: true });
      emit({ ...event, agent, requestId });
    });
  }

  /** @param {string} agent */
  function withdrawAll(agent) {
    for (const request of [...pending.values()]) if (request.agent === agent) request.withdraw();
  }

  /** @param {{ agent: string, requestId: string, answer: unknown }} command */
  function answer({ agent, requestId, answer }) {
    const request = pending.get(requestId);
    if (request?.agent === agent) request.settle(answer ?? null);
  }

  /**
   * @param {string} agent
   * @param {Record<string, any>} request
   * @param {AbortSignal} [signal]
   * @returns {Promise<Decision>}
   */
  async function decide(agent, request, signal) {
    const instead =
      "Führe den Schritt nicht aus und versuche es auch nicht auf einem anderen Weg. Mach mit dem weiter, was ohne ihn geht, oder beende den Auftrag und erkläre, was offen ist.";
    if (!APPROVAL_KINDS.includes(request?.kind)) {
      return { kind: "rejected", reason: `Für diesen Vorgang kann codlero den Nutzer nicht fragen. ${instead}` };
    }
    // Vor der Nachfrage, damit auch „Alles für diesen Auftrag erlauben“ daran nichts ändert.
    if (request.kind === "shell" && changesHistory(request.command)) {
      return { kind: "rejected", reason: GIT_REJECTION };
    }
    if (request.kind === "delete") {
      try {
        board.claim(agent, request.path, { whole: true });
      } catch (err) {
        return { kind: "rejected", reason: /** @type {Error} */ (err).message };
      }
    }
    const tooLong = typeof request.diff === "string" && request.diff.length > MAX_DIFF_LENGTH;
    const shown = tooLong ? { ...request, diff: request.diff.slice(0, MAX_DIFF_LENGTH), truncated: true } : request;
    const answer = /** @type {any} */ (await ask(agent, { type: "approval", request: shown }, signal));

    if (answer === undefined) {
      return { kind: "rejected", reason: "Der Auftrag wurde beendet, bevor der Nutzer zugestimmt hat." };
    }
    if (answer?.decision === "allow") return { kind: "approved" };
    const why = typeof answer?.reason === "string" ? answer.reason.trim() : "";
    return { kind: "rejected", reason: `Der Nutzer hat das abgelehnt.${why ? ` Grund: ${why}` : ""} ${instead}` };
  }

  /**
   * Holt die Erlaubnis für einen Vorgang. Während des Wartens hält das SDK die Verbindung selbst
   * offen. Reißt sie trotzdem ab, stellt es denselben Vorgang noch einmal, der Nutzer soll ihn aber
   * nur einmal sehen.
   *
   * @param {string} agent
   * @param {Record<string, any>} request
   * @param {AbortSignal} [signal]
   * @returns {Promise<Decision>}
   */
  function approve(agent, request, signal) {
    if (!request?.toolCallId) return decide(agent, request, signal);
    const id = JSON.stringify([agent, request]);
    const known = deciding.get(id);
    if (known) return known;
    const decision = decide(agent, request, signal).finally(() => deciding.delete(id));
    deciding.set(id, decision);
    return decision;
  }

  /** @param {string} key */
  async function closeSession(key) {
    withdrawAll(key);
    const session = sessions.get(key);
    if (!session) return;
    sessions.delete(key);
    await session.agent[Symbol.asyncDispose]();
  }

  /** @param {SendCommand} command */
  function customTools({ agent: key, cwd, readOnly, ask: asking }) {
    if (asking) return projectTools(cwd, active.get(key)?.over.signal);
    const terminalTools = createTerminalTools(async (lines, signal) => {
      const answer = /** @type {any} */ (await ask(key, { type: "terminal", lines }, signal));
      return { text: typeof answer?.text === "string" ? answer.text : null };
    });
    const editTools = readOnly ? {} : createEditTools(cwd, (request, signal) => approve(key, request, signal), {
      claim: (path, how) => board.claim(key, path, how),
      changed: (path) => board.changed(key, path),
      // Cursor verwendet dieselben Werkzeuge für mehrere Aufträge einer Sitzung.
      over: () => active.get(key)?.over.signal,
      queues,
    });
    return board.withNews(key, { ...terminalTools, ...board.tools(key, { readOnly }), ...editTools });
  }

  /**
   * Setzt nach Möglichkeit die bisherige Unterhaltung fort, auch nach einem Neustart
   * oder mit einem anderen Modell.
   *
   * @param {SendCommand} command
   */
  async function openSession(command) {
    const { agent: key, cwd, apiKey, model, resumeId, readOnly } = command;
    const config = JSON.stringify([apiKey, model, Boolean(readOnly), Boolean(command.ask)]);
    const existing = sessions.get(key);
    const reusable = !command.once && !command.ask && existing && existing.cwd === cwd &&
      (resumeId === undefined || resumeId === existing.agent.agentId);
    if (reusable && existing.config === config) return existing;

    const previousId = command.ask || command.once ? null : reusable ? existing.agent.agentId : resumeId;
    await closeSession(key);

    const options = {
      apiKey,
      model,
      ...(command.ask ? { systemPrompt: askInstructions, mcpServers: {} } : {}),
      tools: command.ask ? ["mcp"] : readOnly ? READ_ONLY_TOOLS : WORK_TOOLS,
      local: {
        ...(command.ask ? { settingSources: [] } : {}),
        cwd,
        // autoReview darf hier nicht stehen, sonst entscheidet das SDK selbst, statt zu fragen.
        /** @param {Record<string, any>} request @param {{ signal?: AbortSignal }} [context] */
        onToolApproval: (request, context) => command.ask ? Promise.resolve({ kind: "rejected", reason: "Ask erlaubt nur Lesen." }) : approve(key, request, context?.signal),
        customTools: customTools(command),
      },
    };
    let agent;
    if (previousId) {
      try {
        agent = await sdk.Agent.resume(previousId, options);
      } catch (err) {
        if (!(err instanceof sdk.AgentNotFoundError)) throw err;
        emit({
          type: "note",
          agent: key,
          text: "Die frühere Unterhaltung wurde nicht gefunden. Der Agent beginnt ohne Vorwissen.",
        });
      }
    }
    agent ??= await sdk.Agent.create(options);

    const session = { agent, cwd, config };
    sessions.set(key, session);
    return session;
  }

  /**
   * @param {SendCommand} command
   * @param {Turn} turn
   * @returns {Promise<Record<string, unknown>>} Das Ereignis, das den Auftrag abschließt.
   */
  async function runTurn(command, turn) {
    const key = command.agent;
    try {
      if (command.model.id === "openai:codex") {
        await closeSession(key);
        return await runOpenAI(command, emit, approve, turn.over.signal, customTools(command));
      }
      const session = await openSession(command);
      if (turn.cancelled) return { type: "done", agent: key, status: "cancelled" };

      let streamedText = false;
      const { text, images } = command;
      const run = await session.agent.send(images?.length ? { text, images } : text, {
        /** @param {{ update: any }} args */
        onDelta: ({ update }) => {
          if (update.type === "text-delta" && update.text) {
            streamedText = true;
            emit({ type: "text", agent: key, text: update.text });
          }
        },
      });
      turn.run = run;
      if (!command.once) emit({ type: "session", agent: key, sessionId: session.agent.agentId });
      if (turn.cancelled) await run.cancel();

      for await (const event of run.stream()) {
        if (event.type === "tool_call") {
          emit({
            type: "tool",
            agent: key,
            callId: event.call_id,
            name: event.name,
            status: event.status,
          });
        }
      }

      const result = await run.wait();
      if (!streamedText && result.result) {
        emit({ type: "text", agent: key, text: result.result });
      }
      return {
        type: "done",
        agent: key,
        status: result.status,
        message: result.error?.message,
        tokens: result.usage?.totalTokens,
      };
    } catch (err) {
      return turn.cancelled
        ? { type: "done", agent: key, status: "cancelled" }
        : { type: "error", agent: key, ...describeError(sdk, err) };
    }
  }

  /** @param {SendCommand} command */
  async function send(command) {
    const key = command.agent;
    if (active.has(key)) {
      emit({ type: "note", agent: key, text: "Der Agent arbeitet noch." });
      return;
    }

    /** @type {Turn} */
    const turn = { run: undefined, cancelled: false, over: new AbortController() };
    // Ask läuft einmalig und übernimmt weder Sitzungsrechte noch Teamwerkzeuge.
    if (command.model.ask === true || command.ask) {
      let model;
      try {
        model = restrictedModel(command.model);
      } catch {
        emit({ type: "error", agent: key, message: "Ungültige Modellauswahl" });
        return;
      }
      command = { ...command, model, ask: true, readOnly: true, once: true, resumeId: null };
    }
    active.set(key, turn);
    if (!command.ask) board.join(command);
    emit({ type: "started", agent: key });

    const outcome = await runTurn(command, turn);
    turn.over.abort();
    withdrawAll(key);
    if (!command.ask) board.leave(key);
    if (command.once) {
      // Erst schließen, dann melden: Danach wird der Arbeitsordner des Agenten gelöscht.
      await closeSession(key).catch((err) => console.error("Schließen fehlgeschlagen:", err));
    }
    active.delete(key);
    emit(outcome);
  }

  /** @param {string} key */
  async function cancel(key) {
    const turn = active.get(key);
    if (!turn) return;
    turn.cancelled = true;
    turn.over.abort();
    // Beendet auch ein Warten auf Nachrichten.
    board.leave(key);
    // Zuerst, denn das Abbrechen wartet vielleicht auf einen Vorgang, der selbst auf den Nutzer wartet.
    withdrawAll(key);
    if (turn.run) await turn.run.cancel();
  }

  /**
   * Bricht ab und schließt alles, dessen Name mit `prefix` beginnt.
   * @param {string} prefix
   */
  async function close(prefix) {
    requests.close(prefix);
    /** @param {Map<string, unknown>} map */
    const matching = (map) => [...map.keys()].filter((key) => key.startsWith(prefix));
    await Promise.allSettled(matching(active).map(cancel));
    await Promise.allSettled(matching(sessions).map(closeSession));
  }

  /** @param {any} command */
  async function handle(command) {
    switch (command.type) {
      case "loginChatGPT":
        return loginChatGPT(emit);
      case "logoutChatGPT":
        return logoutChatGPT(emit);
      case "send":
        return send(command);
      case "aiRequest":
        return requests.start(command);
      case "cancel":
        requests.cancel(command.agent);
        return cancel(command.agent);
      case "answer":
        return answer(command);
      case "close":
        return close(command.prefix);
      default:
        throw new Error(`Unbekannter Befehl: ${command.type}`);
    }
  }

  return { handle, closeAll: () => close("") };
}
