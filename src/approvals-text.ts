export type ApprovalRequest = { kind: string; [key: string]: unknown };

/** Ein Teil der Anfrage. `code` und `diff` stehen in einem eigenen, scrollbaren Feld. */
export type Detail =
  | { type: "line"; label: string; text: string }
  | { type: "code"; label: string; text: string }
  | { type: "diff"; label: string; lines: DiffLine[] };

export type DiffLine = { kind: "added" | "removed" | "same" | "gap"; text: string };

export type Description = { title: string; details: Detail[]; reason: string; truncated: boolean };

/** Vom Namen eines Agenten der Teil, der den Chat nennt: `<chat>:lead` oder `<chat>:<plan>:<agent>`. */
export const chatOf = (agent: string) => agent.split(":")[0];

/**
 * Macht Zeichen sichtbar, die etwas verstecken oder die Reihenfolge der Anzeige umdrehen können.
 * Sonst sieht ein Befehl vielleicht harmloser aus, als er ist.
 */
export function reveal(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(
      /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b\u200c\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g,
      (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
}

/** Zerlegt die Änderung in Zeilen. Bei einer neuen Datei ist es ihr ganzer Inhalt ohne Vorzeichen. */
export function diffLines(diff: string, isNewFile: boolean): DiffLine[] {
  const lines = reveal(diff).split("\n");
  if (isNewFile) {
    if (lines.length > 1 && lines.at(-1) === "") lines.pop();
    return lines.map((line) => ({ kind: "added", text: `+ ${line}` }));
  }
  return lines.map((line) => {
    if (line.startsWith("+")) return { kind: "added", text: line };
    if (line.startsWith("-")) return { kind: "removed", text: line };
    if (line === "..." || line.startsWith("@@")) return { kind: "gap", text: line };
    return { kind: "same", text: line };
  });
}

export type ChangeCount = { added: number; removed: number };

export function countChanges(lines: DiffLine[]): ChangeCount {
  const count = { added: 0, removed: 0 };
  for (const { kind } of lines) if (kind === "added" || kind === "removed") count[kind]++;
  return count;
}

/** Der Umfang in Worten, denn „+12 −3“ lesen Screenreader unverständlich vor. */
export function changeLabel({ added, removed }: ChangeCount, truncated: boolean): string {
  const lines = (count: number) => `${truncated ? "mindestens " : ""}${count} ${count === 1 ? "Zeile" : "Zeilen"}`;
  return `${lines(added)} hinzugefügt, ${lines(removed)} entfernt`;
}

export type Answer = { decision: "allow" } | { decision: "reject"; reason?: string };

export function rejection(text: string): Answer {
  const reason = text.trim();
  return reason ? { decision: "reject", reason } : { decision: "reject" };
}

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const line = (label: string, text: string): Detail => ({ type: "line", label, text: reveal(text) });
const json = (label: string, value: unknown): Detail => ({
  type: "code",
  label,
  text: reveal(JSON.stringify(value, null, 2) ?? "nichts"),
});

/** `null` heißt, die Art ist unbekannt oder es fehlt etwas, ohne das man nicht entscheiden kann. */
function describeKnown(request: ApprovalRequest): Pick<Description, "title" | "details"> | null {
  const { command, workingDirectory, path, diff, isNewFile, serverName, toolName, args } = request;
  switch (request.kind) {
    case "shell":
      if (!isText(command)) return null;
      return {
        title: "Befehl ausführen",
        details: [
          { type: "code", label: "Befehl", text: reveal(command) },
          line("Ordner", isText(workingDirectory) ? workingDirectory : "nicht angegeben"),
        ],
      };
    case "write": {
      if (!isText(path) || typeof diff !== "string") return null;
      const isNew = isNewFile === true;
      const change: Detail = diff
        ? { type: "diff", label: isNew ? "Inhalt" : "Änderung", lines: diffLines(diff, isNew) }
        : line("Inhalt", isNew ? "Die Datei ist leer." : "Die Änderung wurde nicht mitgeschickt.");
      return { title: isNew ? "Datei anlegen" : "Datei ändern", details: [line("Datei", path), change] };
    }
    case "delete":
      return isText(path) ? { title: "Datei löschen", details: [line("Datei", path)] } : null;
    case "read":
      return isText(path) ? { title: "Außerhalb des Projekts lesen", details: [line("Pfad", path)] } : null;
    case "mcp":
      if (!isText(toolName)) return null;
      return {
        title: "Werkzeug benutzen",
        details: [
          line("Werkzeug", toolName),
          line("MCP-Server", isText(serverName) ? serverName : "nicht angegeben"),
          json("Argumente", args),
        ],
      };
    default:
      return null;
  }
}

/** Beschreibt, was passiert, wenn der Nutzer zustimmt. */
export function describeRequest(request: ApprovalRequest): Description {
  const known = describeKnown(request) ?? { title: "Unbekannter Vorgang", details: [json("Anfrage", request)] };
  return {
    ...known,
    reason: isText(request.reason) ? reveal(request.reason) : "",
    truncated: request.truncated === true,
  };
}

/** Löschen und alles, was codlero nicht einordnen kann. */
export const isRisky = (request: ApprovalRequest) => request.kind === "delete" || describeKnown(request) === null;

/** Der Pfad einer Anfrage, zerlegt in Ordner und Dateiname. Zusammen ergeben beide wieder den ganzen Pfad. */
export function fileOf({ kind, path }: ApprovalRequest): { folder: string; name: string } | null {
  if (!["write", "delete", "read"].includes(kind) || !isText(path)) return null;
  // Erst trennen, dann sichtbar machen: reveal() fügt selbst Backslashes ein.
  const [, folder = "", name = path] = /^(.*[\\/])?([^\\/]+[\\/]*)$/s.exec(path) ?? [];
  return { folder: reveal(folder), name: reveal(name) };
}

/** Was ein Screenreader zu einer neuen Anfrage vorliest. */
export function announcement(label: string, { title, details }: Description, waiting: number): string {
  const [first] = details;
  const subject = first.type === "diff" ? "" : first.text.split("\n")[0].slice(0, 120);
  const what = [label, title, subject].filter(Boolean).join(": ");
  return waiting > 1 ? `${waiting} Anfragen warten. Neu: ${what}` : `Erlaubnis nötig. ${what}`;
}
