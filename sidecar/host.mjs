// @ts-check
import { describeError } from "./errors.mjs";

/**
 * @typedef {{ id: string, params?: { id: string, value: string }[] }} Model
 * @typedef {{
 *   agent: string, cwd: string, apiKey: string, model: Model, text: string,
 *   images?: { data: string, mimeType: string }[],
 *   resumeId?: string | null, readOnly?: boolean, once?: boolean,
 * }} SendCommand
 * @typedef {{ agent: any, cwd: string, config: string }} Session
 * @typedef {{ run: any, cancelled: boolean }} Turn
 */

const READ_ONLY_TOOLS = ["read", "grep", "glob", "ls"];

/**
 * Verwaltet Agenten-Sitzungen. Jeder Agent hat einen eindeutigen Namen (`agent`),
 * mehrere dürfen gleichzeitig laufen.
 *
 * @param {{ sdk: Record<string, any>, emit: (event: Record<string, unknown>) => void }} deps
 */
export function createHost({ sdk, emit }) {
  /** @type {Map<string, Session>} */
  const sessions = new Map();
  /** @type {Map<string, Turn>} */
  const active = new Map();

  /** @param {string} key */
  async function closeSession(key) {
    const session = sessions.get(key);
    if (!session) return;
    sessions.delete(key);
    await session.agent[Symbol.asyncDispose]();
  }

  /**
   * Setzt nach Möglichkeit die bisherige Unterhaltung fort, auch nach einem Neustart
   * oder mit einem anderen Modell.
   *
   * @param {SendCommand} command
   */
  async function openSession({ agent: key, cwd, apiKey, model, resumeId, readOnly }) {
    const config = JSON.stringify([apiKey, model, Boolean(readOnly)]);
    const existing = sessions.get(key);
    if (existing && existing.cwd === cwd && existing.config === config) return existing;

    const previousId = existing?.cwd === cwd ? existing.agent.agentId : resumeId;
    await closeSession(key);

    const options = {
      apiKey,
      model,
      local: { cwd, autoReview: true },
      ...(readOnly ? { tools: READ_ONLY_TOOLS } : {}),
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
    const turn = { run: undefined, cancelled: false };
    active.set(key, turn);
    emit({ type: "started", agent: key });

    const outcome = await runTurn(command, turn);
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
    if (turn.run) await turn.run.cancel();
  }

  /**
   * Bricht ab und schließt alles, dessen Name mit `prefix` beginnt.
   * @param {string} prefix
   */
  async function close(prefix) {
    /** @param {Map<string, unknown>} map */
    const matching = (map) => [...map.keys()].filter((key) => key.startsWith(prefix));
    await Promise.allSettled(matching(active).map(cancel));
    await Promise.allSettled(matching(sessions).map(closeSession));
  }

  /** @param {any} command */
  async function handle(command) {
    switch (command.type) {
      case "send":
        return send(command);
      case "cancel":
        return cancel(command.agent);
      case "close":
        return close(command.prefix);
      default:
        throw new Error(`Unbekannter Befehl: ${command.type}`);
    }
  }

  return { handle, closeAll: () => close("") };
}
