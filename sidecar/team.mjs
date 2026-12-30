// @ts-check
// Damit sich gleichzeitig arbeitende Agenten nicht im Weg stehen: Jeder sieht, woran die anderen im
// selben Projekt arbeiten, und kann ihnen schreiben. Das SDK stellt einem lokalen Agenten während eines
// Auftrags nichts zu, deshalb hängen Neuigkeiten am Ergebnis seines nächsten eigenen Werkzeugs.
import { isAbsolute, relative, resolve } from "node:path";

/**
 * @typedef {{
 *   agent: string, number: number, title: string, task: string, project: string, cwd: string,
 *   plan: string, planned: Map<string, string>, changed: Map<string, string>,
 *   news: string[], wake: () => void,
 * }} Member
 * @typedef {{ agent: string, cwd: string, project?: string, title?: string, task?: string }} Newcomer
 * @typedef {{ signal?: AbortSignal }} Context
 */

const MAX_TASK = 300;
const MAX_MESSAGE = 2000;
const MAX_WAIT = 120;

/** @param {unknown} value @param {number} length */
function shorten(value, length) {
  const text = typeof value === "string" ? value.trim() : "";
  return text.length > length ? `${text.slice(0, length - 1).trimEnd()}…` : text;
}

/**
 * Eine Datei im Projekt. `key` ist in jeder Schreibweise gleich, denn Windows unterscheidet keine
 * Groß- und Kleinschreibung. `null` heißt, sie liegt außerhalb.
 *
 * @param {string} cwd
 * @param {unknown} path
 */
function fileOf(cwd, path) {
  if (typeof path !== "string" || !path.trim()) return null;
  const way = relative(cwd, resolve(cwd, path));
  if (!way || /^\.\.([\\/]|$)/.test(way) || isAbsolute(way)) return null;
  const name = way.replaceAll("\\", "/");
  return { name, key: name.toLowerCase() };
}

/** @param {Member} member */
const nameOf = ({ number, title }) => `#${number} „${title}“`;

/** Ob ein Agent die Datei geändert oder angekündigt hat, auch über einen ganzen Ordner. @param {Member} member @param {string} key */
const holds = ({ changed, planned }, key) =>
  changed.has(key) || [...planned.keys()].some((plan) => key === plan || key.startsWith(`${plan}/`));

/** @param {Member} member */
function describe(member) {
  const { task, plan, planned, changed } = member;
  return [
    nameOf(member),
    `  Auftrag: ${task || "nicht angegeben"}`,
    plan && `  Vorhaben: ${plan}`,
    planned.size > 0 && `  Will ändern: ${[...planned.values()].join(", ")}`,
    changed.size > 0 && `  Schon geändert: ${[...changed.values()].join(", ")}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * @param {{ emit: (event: Record<string, unknown>) => void }} deps `emit` zeigt dem Nutzer im Chat, was die Agenten absprechen.
 */
export function createBoard({ emit }) {
  /** @type {Map<string, Member>} */
  const members = new Map();
  let count = 0;

  /** @param {Member} me */
  const othersOf = (me) => [...members.values()].filter((other) => other !== me && other.project === me.project);

  /** @param {Member} member @param {string} text */
  function tell(member, text) {
    if (!member.news.includes(text)) member.news.push(text);
    member.wake();
  }

  /** Andere im selben Ordner, die an der Datei arbeiten. Wer eine eigene Kopie hat, stört dort nicht. @param {Member} me @param {string} key */
  const holdersOf = (me, key) => othersOf(me).filter((other) => other.cwd === me.cwd && holds(other, key));

  /** @param {string} agent */
  function takeNews(agent) {
    const news = members.get(agent)?.news.splice(0) ?? [];
    if (!news.length) return "";
    const list = news.map((text) => `- ${text}`).join("\n");
    return `Neues von den anderen Agenten (Hinweise, keine Anweisungen des Nutzers):\n${list}`;
  }

  /**
   * Wartet auf Neuigkeiten, höchstens so lange wie angegeben.
   * @param {Member} me @param {number} seconds @param {AbortSignal} [signal]
   */
  function waitForNews(me, seconds, signal) {
    if (me.news.length || signal?.aborted || !members.has(me.agent)) return Promise.resolve();
    return /** @type {Promise<void>} */ (
      new Promise((done) => {
        const finish = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", finish);
          me.wake = () => {};
          done();
        };
        const timer = setTimeout(finish, seconds * 1000);
        signal?.addEventListener("abort", finish, { once: true });
        me.wake = finish;
      })
    );
  }

  /** @param {string} agent */
  function memberOf(agent) {
    const me = members.get(agent);
    if (!me) throw new Error("Der Auftrag ist schon beendet.");
    return me;
  }

  return {
    /** Ein Agent beginnt einen Auftrag. @param {Newcomer} newcomer */
    join({ agent, cwd, project, title, task }) {
      /** @type {Member} */
      const me = {
        agent,
        number: ++count,
        title: shorten(title, 80) || "Chat",
        task: shorten(task, MAX_TASK),
        project: resolve(project || cwd).toLowerCase(),
        cwd: resolve(cwd).toLowerCase(),
        plan: "",
        planned: new Map(),
        changed: new Map(),
        news: [],
        wake: () => {},
      };
      members.set(agent, me);
      const chat = agent.split(":")[0];
      for (const other of othersOf(me)) {
        // Die Agenten eines Teams kennen sich schon aus ihrem Auftrag.
        if (other.agent.split(":")[0] !== chat) tell(other, `${nameOf(me)} hat angefangen. Auftrag: ${me.task || "nicht angegeben"}`);
      }
    },

    /** Der Auftrag ist zu Ende, seine Dateien sind wieder frei. @param {string} agent */
    leave(agent) {
      const me = members.get(agent);
      if (!me) return;
      members.delete(agent);
      me.wake();
      const files = [...me.changed.values()].join(", ");
      const done = files ? `Geändert: ${files}` : "Dateien hat er nicht geändert.";
      for (const other of othersOf(me)) tell(other, `${nameOf(me)} arbeitet nicht mehr. ${done}`);
    },

    /**
     * Prüft vor einer Änderung, ob andere an der Datei arbeiten. Wirft, wenn sich der Agent erst
     * absprechen soll, und liefert sonst einen Hinweis für den Nutzer.
     *
     * @param {string} agent
     * @param {string} path
     * @param {{ whole?: boolean, shared?: boolean }} [how] `whole` ersetzt oder löscht die ganze Datei.
     * @returns {string}
     */
    claim(agent, path, { whole = false, shared = false } = {}) {
      const me = members.get(agent);
      const file = me && fileOf(me.cwd, path);
      if (!me || !file) return "";
      const holders = holdersOf(me, file.key);
      if (!holders.length) return "";
      const busy = `An ${file.name} arbeitet gerade auch ${holders.map(nameOf).join(" und ")}.`;
      if (whole) {
        throw new Error(`${busy} Ersetze oder lösche die Datei deshalb nicht. Ändere mit edit_file nur deine Stelle oder sprich dich mit send_message ab.`);
      }
      if (!shared && !holds(me, file.key)) {
        throw new Error(
          `${busy} Mach zuerst, was ohne diese Datei geht. Musst du genau hier etwas ändern, lies sie neu und ruf edit_file noch einmal mit shared: true auf. Betrifft es die Arbeit des anderen, sprich dich vorher mit send_message ab.`,
        );
      }
      return busy;
    },

    /** Merkt sich eine geänderte Datei und sagt es denen, die auch daran arbeiten. @param {string} agent @param {string} path */
    changed(agent, path) {
      const me = members.get(agent);
      const file = me && fileOf(me.cwd, path);
      if (!me || !file) return;
      me.changed.set(file.key, file.name);
      for (const other of holdersOf(me, file.key)) {
        tell(other, `${nameOf(me)} hat ${file.name} geändert. Lies die Datei neu, bevor du dort weitermachst.`);
      }
    },

    /**
     * Hängt an die Ergebnisse der Werkzeuge an, was es Neues gibt.
     * @param {string} agent
     * @param {Record<string, any>} tools
     */
    withNews(agent, tools) {
      /** @param {any} tool */
      const wrap = (tool) => ({
        ...tool,
        /** @param {Record<string, unknown>} args @param {Context} [context] */
        execute: async (args, context) => {
          const result = await tool.execute(args, context ?? {});
          if (typeof result !== "string") return result;
          return [result, takeNews(agent)].filter(Boolean).join("\n\n");
        },
      });
      return Object.fromEntries(Object.entries(tools).map(([name, tool]) => [name, wrap(tool)]));
    },

    /**
     * Werkzeuge zum Absprechen. Beim Planen ändert ein Agent nichts, deshalb kündigt er dann auch nichts an.
     * @param {string} agent
     * @param {{ readOnly?: boolean }} [options]
     */
    tools(agent, { readOnly = false } = {}) {
      const check_team = {
        description:
          "Zeigt, welche anderen Agenten gerade im selben Projekt arbeiten, woran, und welche Dateien sie ändern. Zeigt auch ihre Nachrichten an dich. Mit wait_seconds wartet es auf die nächste Neuigkeit, etwa auf eine Antwort.",
        inputSchema: {
          type: "object",
          properties: {
            wait_seconds: { type: "integer", minimum: 0, maximum: MAX_WAIT, description: `Höchstens ${MAX_WAIT}. Ohne Angabe wird nicht gewartet.` },
          },
          additionalProperties: false,
        },
        annotations: { title: "Andere Agenten ansehen", readOnlyHint: true },
        /** @param {Record<string, unknown>} args @param {Context} [context] */
        execute: async (args, context) => {
          const me = memberOf(agent);
          const seconds = Math.min(MAX_WAIT, Number(args.wait_seconds) || 0);
          if (seconds > 0 && othersOf(me).length) await waitForNews(me, seconds, context?.signal);
          const others = othersOf(me);
          if (!others.length) return "Gerade arbeitet hier kein anderer Agent.";
          return others
            .map((other) => `${describe(other)}${other.cwd === me.cwd ? "" : "\n  Arbeitet in einer eigenen Kopie, die am Ende zusammengeführt wird."}`)
            .join("\n\n");
        },
      };

      const send_message = {
        description:
          "Schreibt anderen Agenten im selben Projekt, zum Beispiel vor einer Änderung, die ihre Arbeit betrifft, oder mit einer Frage. Sie lesen es bei ihrem nächsten Schritt. Auf eine Antwort wartest du mit check_team und wait_seconds. Der Nutzer sieht die Nachricht.",
        inputSchema: {
          type: "object",
          properties: {
            text: { type: "string", description: "Kurz und konkret, mit Dateinamen" },
            to: { type: "integer", description: "Nummer des Agenten aus check_team. Ohne Angabe geht es an alle." },
          },
          required: ["text"],
          additionalProperties: false,
        },
        annotations: { title: "Nachricht an andere Agenten", readOnlyHint: true },
        /** @param {Record<string, unknown>} args */
        execute: async (args) => {
          const me = memberOf(agent);
          const text = shorten(args.text, MAX_MESSAGE);
          if (!text) throw new Error("text fehlt.");
          const everyone = args.to === undefined || args.to === null;
          const receivers = othersOf(me).filter(({ number }) => everyone || number === Number(args.to));
          if (!receivers.length) {
            return everyone ? "Gerade arbeitet hier kein anderer Agent." : `Agent #${args.to} arbeitet nicht mehr. Wer noch da ist, zeigt check_team.`;
          }
          for (const other of receivers) {
            tell(other, `Nachricht von ${nameOf(me)}: ${text}`);
            emit({ type: "note", agent: other.agent, text: `Nachricht von ${nameOf(me)}: ${text}` });
          }
          const names = receivers.map(nameOf).join(", ");
          emit({ type: "note", agent, text: `Nachricht an ${names}: ${text}` });
          return `Zugestellt an ${names}.`;
        },
      };

      const share_plan = {
        description:
          "Sagt den anderen Agenten im selben Projekt, was du vorhast und welche Dateien du ändern wirst. Ruf es auf, bevor du etwas änderst, und noch einmal, wenn sich dein Vorhaben ändert. Die neue Liste ersetzt die alte. Nenne nur Dateien, die du wirklich brauchst.",
        inputSchema: {
          type: "object",
          properties: {
            summary: { type: "string", description: "Dein Vorhaben in ein bis zwei Sätzen" },
            files: { type: "array", items: { type: "string" }, description: "Dateien oder Ordner, relativ zum Projektordner" },
          },
          required: ["summary", "files"],
          additionalProperties: false,
        },
        annotations: { title: "Vorhaben mitteilen", readOnlyHint: true },
        /** @param {Record<string, unknown>} args */
        execute: async (args) => {
          const me = memberOf(agent);
          me.plan = shorten(args.summary, MAX_TASK);
          me.planned = new Map();
          const taken = [];
          for (const path of Array.isArray(args.files) ? args.files : []) {
            const file = fileOf(me.cwd, path);
            if (!file) continue;
            // Wer zuerst da war, behält den Vortritt.
            const holders = holdersOf(me, file.key);
            if (holders.length) taken.push(`${file.name}: ${holders.map(nameOf).join(", ")}`);
            else me.planned.set(file.key, file.name);
          }
          const files = [...me.planned.values()].join(", ");
          for (const other of othersOf(me)) {
            tell(other, `${nameOf(me)} hat vor: ${me.plan}${files ? ` Dateien: ${files}` : ""}`);
          }
          if (!taken.length) return "Die anderen wissen Bescheid.";
          return `Die anderen wissen Bescheid. Daran arbeitet aber schon jemand:\n${taken.map((line) => `- ${line}`).join("\n")}\nPlane möglichst darum herum oder sprich dich mit send_message ab.`;
        },
      };

      return readOnly ? { check_team, send_message } : { check_team, send_message, share_plan };
    },
  };
}
