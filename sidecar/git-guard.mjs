// @ts-check
// Committen und Pushen entscheidet allein der Entwickler. Deshalb laufen solche Befehle eines Agenten
// nie, auch nicht nach „Alles für diesen Auftrag erlauben“. Das ist keine Sandbox: Ein Skript, das
// selbst committet, erkennt die Prüfung nicht.

/** Unterbefehle, die Commits anlegen, übernehmen oder hochladen. */
const BLOCKED = "commit|commit-tree|push|send-pack|merge|pull|cherry-pick|revert|rebase|am";

const VALUE = String.raw`(?:"[^"]*"|'[^']*'|[^\s"'])+`;
/** Optionen vor dem Unterbefehl, deren Wert als eigenes Wort folgt, etwa `git -C ordner commit`. */
const WITH_VALUE = "(?:-c|--(?:git-dir|work-tree|namespace|config-env))";
const OPTION = String.raw`(?:${WITH_VALUE}\s+${VALUE}|(?!${WITH_VALUE}\s)-${VALUE})`;
const COMMAND = new RegExp(
  String.raw`(?<![\w.-])git(?:\.exe)?["']?(?:\s+${OPTION})*\s+["']?(?:${BLOCKED})(?![\w-])`,
  "i",
);

export const GIT_REJECTION =
  "In codlero committen und pushen Agenten nie, auch nicht auf Wunsch. Das entscheidet und macht allein der Entwickler, zum Beispiel im Git-Panel. Gesperrt sind auch merge, pull, rebase, cherry-pick, revert und am. Versuche es nicht auf einem anderen Weg. Lass deine Änderungen ohne Commit stehen und mach mit dem weiter, was sonst noch offen ist.";

/**
 * Ob ein Befehl für PowerShell oder Bash etwas committet oder pusht. Im Zweifel ja, zum Beispiel
 * auch, wenn „git commit“ nur in einem Text vorkommt.
 *
 * @param {unknown} command
 */
export function changesHistory(command) {
  // Ein Befehl kann mit `, \ oder ^ am Zeilenende in der nächsten Zeile weitergehen.
  return typeof command === "string" && COMMAND.test(command.replace(/[`\\^]\r?\n/g, " "));
}
