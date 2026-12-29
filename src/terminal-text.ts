/** Der Teil des Puffers von xterm.js, der zum Lesen nötig ist. */
export type Rows = {
  length: number;
  getLine(y: number): { isWrapped: boolean; translateToString(trimRight?: boolean): string } | undefined;
};

export const MAX_TEXT = 60_000;
const SHORTENED = "[Der Anfang fehlt, die Ausgabe war zu lang.]\n";

/**
 * Liefert die letzten `count` Zeilen als Text. Am Fensterrand umbrochene Zeilen zählen als eine.
 * Leerzeichen am Zeilenende und leere Zeilen am Schluss fallen weg.
 */
export function lastLines(rows: Rows, count: number): string {
  const lines: string[] = [];
  let tail = "";
  for (let y = rows.length - 1; y >= 0 && lines.length < count; y--) {
    const row = rows.getLine(y);
    if (!row) continue;
    // Entfernt nur nie beschriebene Zellen. Ein Leerzeichen genau am Umbruch bleibt erhalten.
    tail = row.translateToString(true) + tail;
    // Die oberste Zeile kann eine Fortsetzung sein, deren Anfang schon aus dem Verlauf gefallen ist.
    if (row.isWrapped && y > 0) continue;
    const line = tail.trimEnd();
    tail = "";
    if (line || lines.length) lines.push(line);
  }
  return shorten(lines.reverse().join("\n"));
}

/** Kürzt am Anfang, denn das Neueste steht unten. */
function shorten(text: string): string {
  if (text.length <= MAX_TEXT) return text;
  // Der Schnitt kann ein Emoji halbieren, der Rest davon wäre kein gültiges Zeichen.
  return SHORTENED + text.slice(SHORTENED.length - MAX_TEXT).replace(/^[\uDC00-\uDFFF]/, "");
}
