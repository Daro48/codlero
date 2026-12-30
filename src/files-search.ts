/** Logik der Suche in der offenen Datei, ohne DOM. */

/** Ein Treffer als Stelle im durchsuchten Text, `end` gehört nicht mehr dazu. */
export type Match = { start: number; end: number };

/**
 * Sucht ohne Rücksicht auf Groß- und Kleinschreibung. Der reguläre Ausdruck läuft über den unveränderten Text.
 * So stimmen die Stellen auch hinter Zeichen wie „İ“, die kleingeschrieben länger sind.
 */
export function findMatches(text: string, query: string, limit: number): { matches: Match[]; more: boolean } {
  const matches: Match[] = [];
  if (!query) return { matches, more: false };
  const pattern = new RegExp(query.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&"), "giu");
  for (const match of text.matchAll(pattern)) {
    if (matches.length === limit) return { matches, more: true };
    matches.push({ start: match.index, end: match.index + match[0].length });
  }
  return { matches, more: false };
}

/** Der erste Treffer ab einer Stelle. Kommt keiner mehr, ist es mit `wrap` der erste, sonst der letzte. */
export function matchFrom(matches: Match[], position: number, wrap: boolean): number {
  const index = matches.findIndex(({ start }) => start >= position);
  if (index >= 0 || !matches.length) return index;
  return wrap ? 0 : matches.length - 1;
}

/** Der nächste oder vorige Treffer. Nach dem letzten geht es beim ersten weiter und umgekehrt. */
export const stepMatch = (current: number, count: number, step: 1 | -1) => (current + step + count) % count;

/** Text neben dem Suchfeld. */
export function counterText(query: string, current: number, count: number, more: boolean): string {
  if (!query) return "";
  return count ? `${current + 1} von ${count}${more ? "+" : ""}` : "Keine Treffer";
}

/** Wo eine Stelle nach einer Änderung des Textes liegt. War sie selbst betroffen, zählt der Anfang der Änderung. */
export function movePosition(before: string, after: string, position: number, selectionEnd = false): number {
  const shared = Math.min(before.length, after.length);
  let start = 0;
  while (start < shared && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  // Ein Einschub direkt hinter der Auswahl gehört nicht mehr dazu.
  if (position < start || start === before.length || (selectionEnd && position === start)) return position;
  let end = 0;
  while (end < shared - start && before.charCodeAt(before.length - end - 1) === after.charCodeAt(after.length - end - 1)) {
    end++;
  }
  return position >= before.length - end ? position + after.length - before.length : start;
}
