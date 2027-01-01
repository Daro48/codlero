import type { ChatSummary } from "./types.ts";

/** Filtern, Gruppieren und Benennen für die Chatliste. Ohne DOM, damit Node es direkt testen kann. */

export type ChatGroup = { label: string; chats: ChatSummary[] };

const LABELS = ["Heute", "Gestern", "Letzte 7 Tage", "Älter"];
const DAY = 24 * 60 * 60 * 1000;

/** Vollständige Bezeichnung, auch wenn die Zeile nur Platz für den Titel hat. */
export function chatLabel(chat: ChatSummary, work: string, beside: boolean, time: string) {
  return [chat.title, work, chat.projectName, beside && "Daneben geöffnet", time].filter(Boolean).join(", ");
}

const CLOCK = new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit" });
const WEEKDAY = new Intl.DateTimeFormat("de-DE", { weekday: "short" });
const DATE = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit" });
const DATE_WITH_YEAR = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", year: "2-digit" });

/** Wie viele Kalendertage ein Zeitpunkt zurückliegt. Gerundet, weil Tage bei der Zeitumstellung 23 oder 25 Stunden haben. */
function daysAgo(time: number, now: number): number {
  const midnight = (value: number) => new Date(value).setHours(0, 0, 0, 0);
  return Math.round((midnight(now) - midnight(time)) / DAY);
}

/** Eine falsch gestellte Uhr kann Zeiten in der Zukunft hinterlassen, sie zählen als heute. */
function groupOf(time: number, now: number): number {
  const days = daysAgo(time, now);
  if (days <= 0) return 0;
  if (days === 1) return 1;
  return days < 7 ? 2 : 3;
}

/** Findet Chats, in deren Titel oder Projektname alle gesuchten Wörter vorkommen. */
export function filterChats(chats: ChatSummary[], query: string): ChatSummary[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return chats.filter(({ title, projectName }) => {
    const text = `${title}\n${projectName}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** Teilt die Chats nach Kalendertagen auf. Die Reihenfolge bleibt, leere Gruppen fehlen. */
export function groupChats(chats: ChatSummary[], now: number): ChatGroup[] {
  const groups: ChatGroup[] = LABELS.map((label) => ({ label, chats: [] }));
  for (const chat of chats) groups[groupOf(chat.updatedAt, now)].chats.push(chat);
  return groups.filter((group) => group.chats.length > 0);
}

/** Kurze Zeitangabe, die zur Überschrift der Gruppe passt: Uhrzeit, Wochentag oder Datum. */
export function timeLabel(time: number, now: number): string {
  if (!time) return "";
  const group = groupOf(time, now);
  if (group < 2) return CLOCK.format(time);
  if (group === 2) return WEEKDAY.format(time);
  const sameYear = new Date(time).getFullYear() === new Date(now).getFullYear();
  return (sameYear ? DATE : DATE_WITH_YEAR).format(time);
}

/** Räumt einen eingegebenen Titel auf. Bleibt nichts übrig, gilt der alte weiter. */
export function cleanTitle(typed: string, old: string): string {
  return typed.replace(/\s+/g, " ").trim() || old;
}
