import type { Agent, Chat, Entry, Model } from "./types.ts";

export const DEFAULT_MODEL: Model = { id: "composer-2.5", name: "Composer 2.5", params: [] };
export const MAX_AGENTS = 6;

export const newId = () => crypto.randomUUID().slice(0, 8);

/** Übernimmt aus `from` das Projekt und die Modelle. Die Agenten zählen in jedem neuen Chat wieder ab a1. */
export function newChat(from?: Pick<Chat, "projectPath" | "projectName" | "agents">): Chat {
  const models = from?.agents.length ? from.agents.map(({ model }) => model) : [DEFAULT_MODEL];
  return {
    id: newId(),
    title: "Neuer Chat",
    projectPath: from?.projectPath ?? "",
    projectName: from?.projectName ?? "",
    updatedAt: Date.now(),
    agents: models.map((model, index) => ({ id: `a${index + 1}`, model: structuredClone(model) })),
    entries: [],
    leadSession: null,
    leadContext: "",
  };
}

/** Ohne Text besteht die Nachricht nur aus Bildern. */
export function titleFrom(text: string): string {
  const line = text.trim().split("\n")[0] || "Bild";
  return line.length > 48 ? `${line.slice(0, 47).trimEnd()}…` : line;
}

/** Windows unterscheidet in Pfaden weder Groß- und Kleinschreibung noch die Richtung der Schrägstriche. */
export function samePath(a: string, b: string): boolean {
  const normal = (path: string) => {
    const windows = /^([a-z]:|\\\\)/i.test(path);
    const plain = windows ? path.replaceAll("/", "\\").toLowerCase() : path;
    return plain.replace(/(?<=.)[\\/]+$/, "");
  };
  return normal(a) === normal(b);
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

// --- Nebeneinander ---

export const MAX_PANES = 4;

/** Liest, welche Chats zuletzt nebeneinander offen waren. Gelöschte und nie gesendete gibt es nicht mehr. */
export function savedPanes(stored: string | null, known: string[]): string[] {
  let ids: unknown;
  try {
    ids = JSON.parse(stored ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(ids)) return [];
  return [...new Set<string>(ids)].filter((id) => known.includes(id)).slice(0, MAX_PANES);
}

// --- Bilder ---

export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
export const MAX_IMAGES = 5;
export const MAX_IMAGE_EDGE = 2000;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** Wählt aus neuen Dateien die aus, die noch in die Nachricht passen, und erklärt, was fehlt. */
export function pickImages<T extends { name: string; type: string }>(files: T[], present: number) {
  const images = files.filter(({ type }) => IMAGE_TYPES.includes(type));
  const accepted = images.slice(0, Math.max(0, MAX_IMAGES - present));
  const hints: string[] = [];
  const wrong = files.filter((file) => !images.includes(file)).map(({ name }) => `„${name}“`);
  if (wrong.length) hints.push(`${wrong.join(", ")} geht nicht. Erlaubt sind Bilder als PNG, JPEG, WebP oder GIF.`);
  if (accepted.length < images.length) hints.push(`Mehr als ${MAX_IMAGES} Bilder pro Nachricht gehen nicht.`);
  return { accepted, hint: hints.join(" ") };
}

/** Erkennt das Format am Anfang der Base64-Daten, denn die Dateiendung stimmt nicht immer. */
export function imageTypeOf(data: string): string | null {
  if (data.startsWith("iVBORw0KGgo")) return "image/png";
  if (data.startsWith("/9j/")) return "image/jpeg";
  if (data.startsWith("R0lGOD")) return "image/gif";
  return data.startsWith("UklGR") ? "image/webp" : null;
}

/** Größe, auf die ein Bild verkleinert wird. `null` heißt, es passt schon. */
export function shrunkSize(width: number, height: number): { width: number; height: number } | null {
  const scale = MAX_IMAGE_EDGE / Math.max(width, height);
  if (scale >= 1) return null;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

type Size = { width: number; height: number };
type Box = Size & { left: number; top: number };

/** Ob ein Bild in Originalgröße über die Fläche hinausragt. Sonst gibt es nichts umzuschalten. */
export function exceeds(image: Size, area: Size): boolean {
  return image.width > area.width || image.height > area.height;
}

/** Das nächste geladene Bild in einer Richtung. Nach dem letzten geht es beim ersten weiter und umgekehrt. */
export function nextImage(loaded: boolean[], current: number, step: 1 | -1): number {
  const count = loaded.length;
  for (let i = 1; i < count; i++) {
    const index = (current + step * i + count) % count;
    if (loaded[index]) return index;
  }
  return current;
}

/**
 * Wie weit nach dem Umschalten der Größe zu scrollen ist, damit derselbe Bildpunkt unter der Maus bleibt.
 * `before` und `after` sind die Lage des Bildes im Fenster vor und nach dem Umschalten.
 */
export function scrollToKeep(point: { x: number; y: number }, before: Box, after: Box): { x: number; y: number } {
  // Liegt der Punkt neben dem Bild, zählt der nächste Rand.
  const share = (offset: number, size: number) => (size > 0 ? Math.min(1, Math.max(0, offset / size)) : 0.5);
  return {
    x: after.left + share(point.x - before.left, before.width) * after.width - point.x,
    y: after.top + share(point.y - before.top, before.height) * after.height - point.y,
  };
}

/** Wurde die App mitten in der Arbeit geschlossen, ist nach dem Laden nichts davon mehr aktiv. */
export function repair(chat: Chat): Chat {
  stopTools(chat.entries);
  for (const entry of chat.entries) {
    if (entry.kind === "plan" && entry.status === "running") entry.status = "interrupted";
  }
  return chat;
}
