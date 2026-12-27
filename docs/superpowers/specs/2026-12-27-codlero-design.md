# codlero: Entwurf

## Ziel

Eine Desktop-App, in der man in einen Chat schreibt, was gebaut werden soll. Je nach gewählter Anzahl arbeiten ein oder mehrere KI-Agenten gemeinsam am Projekt auf dem eigenen PC.

## Aufbau

| Teil | Ordner | Aufgabe |
| --- | --- | --- |
| Oberfläche | `src/` | Chatliste, Verlauf, Agenten und Modelle, Plan, Ablauf der Teamarbeit (TypeScript, Tauri-Fenster) |
| Backend | `src-tauri/` | Hilfsprozess, Schlüssel, Chats speichern, Git-Worktrees und Zusammenführen (Rust) |
| Hilfsprozess | `sidecar/` | Führt lokale Cursor-Agenten über `@cursor/sdk` aus (Node.js) |

Das Cursor SDK gibt es nur für TypeScript und Python, deshalb der Node-Prozess. Rust und Node tauschen JSON-Zeilen über stdin und stdout aus. Jede Nachricht nennt den Agenten: `<chat>:lead` oder `<chat>:<plan>:<agent>`.

- Befehle: `send`, `cancel`, `close`
- Ereignisse: `started`, `session`, `text`, `tool`, `note`, `done`, `error`, `exited`

## Ablauf

**Ein Agent** arbeitet sofort und direkt im Projektordner.

**Mehrere Agenten (bis zu 6):**

1. Agent 1 koordiniert. Er sieht sich das Projekt nur lesend an und schlägt einen Plan vor. Reine Fragen beantwortet er ohne Plan.
2. Der Nutzer startet den Plan, verwirft ihn oder schreibt, was anders werden soll.
3. Der aktuelle Stand wird als Commit gesichert, bei Bedarf wird Git vorher eingerichtet. Jeder Agent bekommt einen eigenen Worktree und Branch `codlero/<chat>-<plan>-<agent>`.
4. Alle arbeiten gleichzeitig, jeder mit seinem gewählten Modell.
5. Fertige Arbeit wird nacheinander in den aktuellen Branch übernommen. Bei einem Konflikt wird der Merge abgebrochen, die Arbeit bleibt auf ihrem Branch. Abgebrochene Arbeit bleibt ebenfalls dort.
6. Der Koordinator erfährt das Ergebnis mit der nächsten Nachricht.

In einem Projekt arbeitet immer nur ein Chat gleichzeitig.

## Tasten

- **Enter** sendet den Chat, auch wenn der Fokus auf der Seite, im Verlauf oder auf einem angeklickten Knopf liegt. Wer einen Knopf mit Tab erreicht, löst ihn mit Enter wie gewohnt aus. Umschalt+Enter macht im Nachrichtenfeld eine neue Zeile. Tippt man außerhalb eines Feldes los, landet der Text im Nachrichtenfeld.
- **Strg+Enter** committet, solange der Fokus im Git-Panel liegt. Im Feld für die Repository-Adresse verbindet es stattdessen. Gepusht wird nie automatisch.

Terminal, Dateien, Git und API-Schlüssel behalten ihre eigenen Tasten.

## Bilder im Chat

Bilder kommen per Strg+V, durch Hineinziehen oder über einen Knopf in die Nachricht. Sie liegen im App-Datenordner, getrennt vom Chat, und gehen auch an die Agenten eines Teams.

## Start aus dem Terminal

`codlero .` öffnet die App mit dem aktuellen Ordner als Projekt. Läuft die App schon, wird sie weiterverwendet.

## Gespeicherte Chats

Jeder Chat ist eine JSON-Datei im App-Datenordner. Gespeichert wird laufend, auch während Agenten schreiben. Nach einem Neustart öffnet sich der letzte Chat, und Agent 1 setzt seine Unterhaltung beim SDK fort. War ein Team mitten in der Arbeit, gilt der Plan als unterbrochen, und die bisherigen Ergebnisse lassen sich übernehmen.

## Git-Panel

Der Knopf „Git“ öffnet rechts ein Panel mit Änderungen, Commit, Push und Verlauf. Es funktioniert mit GitHub, GitLab und jedem anderen Git-Server (Remote `origin`). Die Anmeldung übernimmt der Git Credential Manager, codlero speichert keine Zugangsdaten und lehnt Adressen mit eingebettetem Token ab. Es wird nie mit `--force` gepusht. Solange Agenten im Projekt arbeiten, sind Commit und Push gesperrt.

## Dateien

Ein Panel zeigt links den Ordnerbaum und rechts den Inhalt einer Datei mit Zeilennummern und Syntaxfarben. Es ist nur zum Lesen da. Ordner werden erst beim Aufklappen geladen, `.git` fehlt. Ändert ein Agent die offene Datei, zeigt die Ansicht beim nächsten Auffrischen den neuen Stand. Binärdateien und Dateien über 1 MB werden nicht angezeigt. Der Zugriff ist auf den Projektordner begrenzt: Absolute Pfade, `..` und Verknüpfungen nach außen lehnt das Backend ab.

## Terminal

Strg+Ö öffnet und schließt das Terminal. Rechtsklick fügt ein, die Pfeiltasten blättern in der Historie. Pro Projekt läuft eine PowerShell-Sitzung im Projektordner, sie endet mit der App.

## Aussehen und Größen

Die Oberfläche ist immer hell: Weiß ist die Hauptfarbe, Rot die zweite (Hauptknöpfe, aktive Bereiche), Blau bleibt dezent (Fokus, Links, Auswahl, laufende Arbeit). Chatliste, Terminal, Dateien, Ordnerbaum und Git lassen sich an ihrer Kante größer und kleiner ziehen, mit der Tastatur per Pfeiltasten. Ein Doppelklick auf den Griff setzt die Größe zurück. Die Größen bleiben gespeichert. Hintergrundbild und App-Symbol sind in Weiß, Rot und Blau gehalten.

## Sicherheit

- Der API-Schlüssel liegt in der Windows-Anmeldeinformationsverwaltung. Die Oberfläche kann ihn nicht auslesen, an Node geht er nur über stdin.
- Agenten ändern Dateien und führen Befehle ohne Rückfrage aus. Cursors Auto-Review ist eingeschaltet und soll riskante Befehle blockieren, ist aber keine Sicherheitsgrenze. Auch ein Worktree trennt nur die Dateien, er sperrt niemanden ein.
- Laufwerke und der Benutzerordner werden als Projektordner abgelehnt.
- Endet die App, beendet sich auch der Hilfsprozess mit seinen Agenten.

## Noch offen

- Konflikte in der App lösen, statt sie nur zu melden.
- Ein Installer muss Node.js und den Ordner `sidecar/` mitliefern. Bisher läuft die App nur aus dem Projektordner.
