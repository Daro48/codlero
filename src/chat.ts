import type { Agent, Chat, Entry, Model } from "./types.ts";

export const DEFAULT_MODEL: Model = { id: "composer-2.5", name: "Composer 2.5", params: [] };
export const MAX_AGENTS = 6;

export const newId = () => crypto.randomUUID().slice(0, 8);

export function newChat(from?: Pick<Chat, "projectPath" | "projectName" | "agents">): Chat {
  return {
    id: newId(),
    title: "Neuer Chat",
    projectPath: from?.projectPath ?? "",
    projectName: from?.projectName ?? "",
    updatedAt: Date.now(),
    agents: from ? structuredClone(from.agents) : [{ id: "a1", model: DEFAULT_MODEL }],
    entries: [],
    leadSession: null,
    leadContext: "",
  };
}

export function titleFrom(text: string): string {
  const line = text.trim().split("\n")[0];
  return line.length > 48 ? `${line.slice(0, 47).trimEnd()}…` : line;
}

export function addAgent(agents: Agent[]): Agent[] {
  if (agents.length >= MAX_AGENTS) return agents;
  const next = Math.max(...agents.map(({ id }) => Number(id.slice(1)))) + 1;
  return [...agents, { id: `a${next}`, model: agents[agents.length - 1].model }];
}

function lastOf(entries: Entry[], agent: string): Entry | undefined {
  return entries.findLast((entry) => "agent" in entry && entry.agent === agent);
}

/** Hängt Text an den laufenden Absatz des Agenten an, auch wenn andere dazwischen schreiben. */
export function addText(entries: Entry[], agent: string, text: string): Entry {
  const last = lastOf(entries, agent);
  const lastUser = entries.findLastIndex((entry) => entry.kind === "user" || entry.kind === "plan");
  if (last?.kind === "text" && entries.indexOf(last) > lastUser) {
    last.text += text;
    return last;
  }
  const entry: Entry = { kind: "text", agent, text };
  entries.push(entry);
  return entry;
}

export function addTool(entries: Entry[], agent: string, callId: string, name: string, status: string): Entry {
  for (const entry of entries) {
    const call = entry.kind === "tools" && entry.agent === agent && entry.calls.find((c) => c.callId === callId);
    if (call) {
      call.status = status;
      return entry;
    }
  }
  const last = lastOf(entries, agent);
  const lastUser = entries.findLastIndex((entry) => entry.kind === "user" || entry.kind === "plan");
  if (last?.kind === "tools" && entries.indexOf(last) > lastUser) {
    last.calls.push({ callId, name, status });
    return last;
  }
  const entry: Entry = { kind: "tools", agent, calls: [{ callId, name, status }] };
  entries.push(entry);
  return entry;
}

/** Nach dem Ende eines Agenten läuft keins seiner Werkzeuge mehr. Ohne `agent` gilt das für alle. */
export function stopTools(entries: Entry[], agent?: string): Entry[] {
  const changed: Entry[] = [];
  for (const entry of entries) {
    if (entry.kind !== "tools" || (agent && entry.agent !== agent)) continue;
    const open = entry.calls.filter((call) => call.status === "running");
    for (const call of open) call.status = "stopped";
    if (open.length) changed.push(entry);
  }
  return changed;
}

/** Wurde die App mitten in der Arbeit geschlossen, ist nach dem Laden nichts davon mehr aktiv. */
export function repair(chat: Chat): Chat {
  stopTools(chat.entries);
  for (const entry of chat.entries) {
    if (entry.kind === "plan" && entry.status === "running") entry.status = "interrupted";
  }
  return chat;
}
