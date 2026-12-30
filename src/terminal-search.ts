/** Der Teil des Puffers von xterm.js, der zum Suchen nötig ist. */
export type SearchRows = {
  length: number;
  getLine(y: number): SearchLine | undefined;
};

type SearchLine = {
  isWrapped: boolean;
  length: number;
  getCell(x: number): { getChars(): string; getWidth(): number } | undefined;
  translateToString(trimRight?: boolean): string;
};

export type Place = { row: number; column: number };

/** Ein Treffer in Zellen, so wie `select` von xterm.js ihn erwartet. Er kann über mehrere Zeilen reichen. */
export type Match = Place & { length: number };

/** Macht Texte vergleichbar: ohne Groß und Klein, Umlaute immer als ein Zeichen. */
function fold(text: string): string {
  // Das griechische Schluss-Sigma hängt vom Wortende ab, das gibt es bei einzelnen Zellen nicht.
  return text.normalize("NFC").toLowerCase().replaceAll("ς", "σ").replaceAll("\u00a0", " ");
}

/** Findet alle Stellen von oben nach unten, auch über den Umbruch am Fensterrand hinweg. */
export function findMatches(rows: SearchRows, query: string, columns: number): Match[] {
  const needle = fold(query);
  const matches: Match[] = [];
  if (!needle) return matches;
  let y = 0;
  while (y < rows.length) {
    const top = y;
    let text = "";
    do text += rows.getLine(y++)?.translateToString(true) ?? "";
    while (rows.getLine(y)?.isWrapped);
    // Die Zellen einzeln zu lesen ist langsam und nur bei einem Treffer nötig.
    if (fold(text).includes(needle)) collect(matches, rows, top, y, needle, columns);
  }
  return matches;
}

/** Sucht in den zusammengehörenden Zeilen von `top` bis vor `bottom` und merkt sich zu jedem Zeichen die Zelle. */
function collect(matches: Match[], rows: SearchRows, top: number, bottom: number, needle: string, columns: number) {
  let text = "";
  const starts: number[] = [];
  const ends: number[] = [];
  for (let y = top; y < bottom; y++) {
    const line = rows.getLine(y);
    if (!line) continue;
    const cells = Array.from({ length: Math.min(line.length, columns) }, (_, x) => line.getCell(x));
    // Nie beschriebene Zellen am Ende zählen nicht. Eine bleibt frei, wenn ein breites Zeichen nicht mehr passt.
    const end = cells.findLastIndex((cell) => cell?.getChars()) + 1;
    for (let x = 0; x < end; x++) {
      const width = cells[x]?.getWidth() ?? 1;
      // Die zweite Hälfte eines breiten Zeichens.
      if (!width) continue;
      const chars = fold(cells[x]?.getChars() || " ");
      const start = (y - top) * columns + x;
      text += chars;
      for (let unit = 0; unit < chars.length; unit++) {
        starts.push(start);
        ends.push(start + width);
      }
    }
  }
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length)) {
    const start = starts[at];
    matches.push({
      row: top + Math.floor(start / columns),
      column: start % columns,
      length: ends[at + needle.length - 1] - start,
    });
  }
}

const compare = (a: Place, b: Place) => a.row - b.row || a.column - b.column;

/** Der erste Treffer ab einer Stelle, sonst der letzte davor. Ohne Treffer -1. */
export function nearestMatch(matches: Match[], from: Place): number {
  const index = matches.findIndex((match) => compare(match, from) >= 0);
  return index < 0 ? matches.length - 1 : index;
}

/** Der Treffer genau an einer Stelle, sonst -1. */
export function matchAt(matches: Match[], place: Place): number {
  return matches.findIndex((match) => compare(match, place) === 0);
}

/** Der nächste (1) oder vorige (-1) Treffer. Am Ende geht es von vorn weiter. */
export function stepMatch(count: number, current: number, step: 1 | -1): number {
  return count ? (current + step + count) % count : -1;
}

/** Anzeige neben dem Suchfeld. `current` ist -1, solange kein Treffer ausgewählt ist. */
export function countLabel(count: number, current: number): string {
  if (!count) return "Keine Treffer";
  return current < 0 ? `${count} Treffer` : `${current + 1} von ${count}`;
}
