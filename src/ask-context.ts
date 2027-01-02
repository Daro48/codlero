import { MAX_IMAGES } from "./chat.ts";
import { getActiveEditor, getMonaco } from "./editor-api.ts";
import type { Entry, ImageRef } from "./types.ts";

// Die Modellschnittstelle liefert keine Fenstergröße. Reserve für Werkzeuge und Antwort lassen.
const HISTORY = 180_000;
const cut = " … [gekürzt] … ";

export function excerpt(text: string, limit: number, focus = 0) {
  if (text.length <= limit) return text;
  if (limit < 100) return text.slice(0, Math.max(0, limit));
  const quarter = Math.floor((limit - 2 * cut.length) / 4);
  if (focus <= 2 * quarter) return text.slice(0, 3 * quarter) + cut + text.slice(-quarter);
  if (focus >= text.length - 2 * quarter) return text.slice(0, quarter) + cut + text.slice(-3 * quarter);
  return text.slice(0, quarter) + cut + text.slice(focus - quarter, focus + quarter)
    + cut + text.slice(-quarter);
}

function terms(question: string) {
  return [...new Set(question.toLowerCase().match(/[\p{L}\d_.-]{3,}/gu))].slice(0, 24);
}

function describe(entry: Entry) {
  switch (entry.kind) {
    case "user": return { Nutzer: entry.text, Bilder: entry.images?.map(i => i.id) };
    case "text": return { Agent: entry.agent, Antwort: entry.text };
    case "note": return entry.error ? { Fehler: entry.text } : { Hinweis: entry.text };
    case "tools": return { Agent: entry.agent, Werkzeuge: entry.calls.map(c => [c.name, c.status]) };
    case "plan": return { Plan: entry.status, Teamergebnis: entry.report, Ziel: entry.goal, Aufgaben: entry.tasks, Bilder: entry.images?.map(i => i.id) };
  }
}

export function askImages(history: Entry[], current: ImageRef[]) {
  if (current.length) return current.slice(0, MAX_IMAGES);
  const images: ImageRef[] = [];
  for (let i = history.length - 1; i >= 0 && images.length < MAX_IMAGES; i--) {
    const entry = history[i];
    if (entry.kind !== "user" && entry.kind !== "plan") continue;
    for (const image of entry.images ?? []) {
      if (!images.some(item => item.id === image.id)) images.push(image);
      if (images.length >= MAX_IMAGES) break;
    }
  }
  // Neueste Gruppen auswählen, Reihenfolge innerhalb der Nachrichten erhalten.
  return images;
}

export function askHistory(question: string, history: Entry[], report: string, budget = HISTORY) {
  const limit = Math.min(HISTORY, budget);
  if (limit < 256) return "";
  const rows = history.map((entry, i) => JSON.stringify({ Nr: i + 1, ...describe(entry) }));
  if (report && !history.some(e => e.kind === "plan" && e.report === report)) rows.push(JSON.stringify({ Teamergebnis: report }));
  if (rows.reduce((n, row) => n + row.length + 1, 0) <= limit) return rows.join("\n");

  const words = terms(question);
  const seen = new Set<string>();
  const ranked = rows.map((row, i) => {
    const entry = history[i];
    const agent = entry?.kind === "text" ? entry.agent : "";
    const lower = row.toLowerCase();
    const matches = words.filter(word => lower.includes(word));
    const decision = entry?.kind === "user" ? lower.search(/korrektur|stattdessen|entschied|entscheidung|beschlossen|behalte|verwende|immer |niemals|nicht mehr|ab jetzt|correction|instead|decided|always |never /) : -1;
    const priority = !entry || (entry.kind === "plan" && (entry.report || entry.status === "open")) ? 160
      : decision >= 0 ? 180
      : entry.kind === "note" && entry.error ? 3 : 0;
    return { i, row, agent, score: priority + Math.min(matches.length, 20) * 5,
      focus: decision >= 0 ? decision : lower.indexOf(matches.sort((a,b) => b.length - a.length)[0] ?? "") };
  });
  // Letzte Antwort jedes Agenten und den direkten Gesprächszusammenhang bevorzugen.
  for (const item of ranked.slice().reverse()) {
    if (item.agent && !seen.has(item.agent)) item.score += 55;
    seen.add(item.agent);
    if (item.i >= rows.length - 4) item.score += 30;
    if (item.i && item.score >= 5) ranked[item.i - 1].score += 1;
    if (history[item.i]?.kind === "user" && item.score >= 5 && ranked[item.i + 1]) {
      ranked[item.i + 1].score += 4;
    }
  }
  let remaining = limit - 128;
  const selected: string[] = [];
  for (const { i, row, focus } of ranked.sort((a,b) => b.score - a.score || b.i - a.i)) {
    if (remaining < 256) break;
    selected[i] = excerpt(row, Math.min(12_000, Math.floor(limit / 8), remaining - 1), focus);
    remaining -= selected[i].length + 1;
  }
  return "[Langer Verlauf: Auszüge nach Frage, Entscheidungen, Team und Aktualität, Lücken möglich]\n"
    + selected.filter(Boolean).join("\n");
}

export function relative(root: string, file: string) {
  const normalize = (s: string) => s.replaceAll("\\", "/");
  const prefix = normalize(root).replace(/^\/\/\?\/UNC\//i, "//").replace(/^\/\/\?\//, "")
    .replace(/\/+$/, "") + "/";
  const path = normalize(file);
  const windows = /^(?:[a-z]:\/|\/\/)/i.test(prefix);
  if (!root || !(windows ? path.toLowerCase().startsWith(prefix.toLowerCase()) : path.startsWith(prefix))) return "";
  const result = path.slice(prefix.length);
  return result.split("/").some(part => !part || part === "." || part === "..") ? "" : result;
}

export async function askEditor(root: string, question: string, active = getActiveEditor(), runtime = getMonaco, open?: boolean, paths: string[] = []) {
  if (!active) return "";
  try {
    const monaco = await runtime();
    const model = active.getModel();
    const parts: string[] = [];
    let remaining = 48_000;
    for (const file of new Set([model, ...monaco.editor.getModels()])) {
      if (!file || file.uri.scheme !== "file") continue;
      const path = relative(root, file.uri.fsPath);
      if (!path) continue;
      const current = file === model;
      if (!current && open !== true && (open === false || !question.toLowerCase().includes(path.split("/").at(-1)!.toLowerCase()))) continue;
      if (/(^|\/)(?:\.git|\.env(?:\..*)?|id_rsa|id_ed25519|.*\.(?:pem|key|pfx))$/i.test(path)) continue;
      paths.push(path);
      const cursor = current ? active.getPosition() : null;
      const selection = current ? active.getSelection() : null;
      const marked = selection && !selection.isEmpty() ? file.getValueInRange(selection) : "";
      const value = file.getValue();
      const lower = cursor ? "" : value.toLowerCase();
      const match = cursor ? undefined : terms(question).sort((a,b) => b.length - a.length).find(word => lower.includes(word));
      const focus = cursor ? file.getOffsetAt(cursor) : match ? lower.indexOf(match) : 0;
      const part = JSON.stringify({ Datei: path, aktiv: current, Cursor: cursor,
        Markierung: excerpt(marked, 12_000), Editorstand: excerpt(value, Math.min(remaining, 24_000), focus) });
      parts.push(part);
      remaining -= part.length;
      if (remaining < 512 || parts.length >= 8) {
        parts.push("[Editor-Kontext begrenzt]");
        break;
      }
    }
    return excerpt(parts.join("\n"), 48_000);
  } catch {
    return "[Editorstand nicht verfügbar]";
  }
}
