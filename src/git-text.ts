const SECRET_FILE = /(^|\/)(\.env(\.(?!example$|sample$)[^/]+)?|id_(rsa|ed25519)|[^/]+\.(pem|key|pfx))$/i;

/** Ob eine Datei ihrem Namen nach geheime Daten enthalten könnte. */
export const isSecret = (path: string): boolean => SECRET_FILE.test(path);

/** Trennt einen Pfad von Git in Ordner und Name. Ein Ordner als Ziel behält seinen Schrägstrich im Namen. */
export function splitPath(path: string): { folder: string; name: string } {
  const cut = path.replace(/\/+$/, "").lastIndexOf("/");
  return { folder: path.slice(0, Math.max(0, cut)), name: path.slice(cut + 1) };
}

function isoDate(date: Date): string {
  const pad = (value: number, length = 2) => String(value).padStart(length, "0");
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Macht aus JJJJ-MM-TT „heute“, „gestern“ oder TT.MM.JJJJ. Unlesbares bleibt, wie es ist. */
export function dateLabel(date: string, today: Date): string {
  if (date === isoDate(today)) return "heute";
  // Über den Kalendertag statt minus 24 Stunden, denn bei der Zeitumstellung ist ein Tag kürzer oder länger.
  if (date === isoDate(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1))) return "gestern";
  const [, year, month, day] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date) ?? [];
  if (!year || isoDate(new Date(Number(year), Number(month) - 1, Number(day))) !== date) return date;
  return `${day}.${month}.${year}`;
}
