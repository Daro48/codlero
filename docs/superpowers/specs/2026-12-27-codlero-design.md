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

- Befehle: `send`, `cancel`, `close`, `answer`
- Ereignisse: `started`, `session`, `text`, `tool`, `note`, `approval`, `terminal`, `withdrawn`, `done`, `error`, `exited`

Mit `approval` fragt ein Agent um Erlaubnis, mit `terminal` nach der Ausgabe des Terminals. Die Oberfläche antwortet mit `answer`. `withdrawn` heißt, dass eine Anfrage keine Antwort mehr braucht.

## Ablauf

**Ein Agent** arbeitet sofort und direkt im Projektordner.

**Mehrere Agenten (bis zu 6):**

1. Agent 1 koordiniert. Er sieht sich das Projekt nur lesend an und schlägt einen Plan vor. Reine Fragen beantwortet er ohne Plan.
2. Der Nutzer startet den Plan, verwirft ihn oder schreibt, was anders werden soll.
3. Bei Bedarf wird Git eingerichtet. Jeder Agent bekommt den aktuellen Stand samt offener Änderungen in einem eigenen Worktree mit Branch `codlero/<chat>-<plan>-<agent>`.
4. Alle arbeiten gleichzeitig, jeder mit seinem gewählten Modell.
5. Fertige Arbeit wird nacheinander als offene Änderungen in den Projektordner übernommen, ohne Commit. Bei einem Konflikt, auch mit eigenen offenen Änderungen, bleibt der Projektordner unverändert und die Arbeit auf ihrem Branch. Abgebrochene Arbeit bleibt ebenfalls dort.
6. Der Koordinator erfährt das Ergebnis mit der nächsten Nachricht.

**Mehrere Chats** dürfen gleichzeitig im selben Projekt arbeiten. Einzelne Agenten teilen sich dabei den Projektordner. Git-Schritte wie Sichern und Zusammenführen laufen nacheinander.

**Absprache:** Damit sich die Agenten nicht im Weg stehen, führt der Hilfsprozess eine gemeinsame Übersicht (`sidecar/team.mjs`).

- `check_team` zeigt, wer im Projekt woran arbeitet und welche Dateien er ändert. `share_plan` kündigt das eigene Vorhaben an, `send_message` schreibt anderen. Nachrichten stehen auch im Chat.
- Neuigkeiten kommen mit dem Ergebnis des nächsten eigenen Werkzeugs an, denn das SDK stellt einem lokalen Agenten während eines Auftrags nichts zu. Wer gerade nur liest oder Befehle ausführt, erfährt sie also etwas später.
- Arbeitet schon ein anderer an einer Datei, lehnt `edit_file` den ersten Versuch ab und nennt ihn. Mit `shared` ändert der Agent danach trotzdem seine Stelle. Ganz ersetzen oder mit dem Löschwerkzeug entfernen lässt sich eine solche Datei nicht.
- Änderungen an derselben Datei laufen auch über mehrere Chats nacheinander. Mit dem Ende eines Auftrags sind seine Dateien wieder frei.
- Was ein Agent über einen Befehl im Terminal ändert, erfasst die Übersicht nicht.

## Chats nebeneinander

Bis zu vier Chats stehen nebeneinander, jeder mit eigenem Verlauf, eigenen Anfragen und eigenem Eingabefeld. Der Knopf neben „Neuer Chat“ öffnet einen neuen daneben, ◫ oder Strg+Klick in der Chatliste einen vorhandenen. Ein Klick in der Liste ersetzt den aktiven Chat. Ist der gewählte schon zu sehen, wird sein Bereich aktiv.

Ein Bereich ist immer aktiv, erkennbar am roten Strich. Nach ihm richten sich Projektordner, Terminal, Dateien und Git. × schließt nur den Bereich: Der Chat bleibt in der Liste, und seine Agenten arbeiten weiter. In schmalen Fenstern scrollt die Reihe seitlich.

## Erlaubnis

Vor Änderungen, Löschen und Befehlen fragt die App. Zur Wahl stehen „Erlauben“, „Ablehnen“ und „Alles für diesen Auftrag erlauben“. Lesen im Projekt geht ohne Nachfrage.

**Committen und pushen** kann nur der Entwickler. Die App lehnt solche Git-Befehle eines Agenten ohne Nachfrage ab, auch nach „Alles für diesen Auftrag erlauben“. Dazu gehören `merge`, `pull`, `rebase`, `cherry-pick`, `revert` und `am`. Ein Skript, das selbst committet, erkennt sie nicht. Die Teamarbeit legt intern Commits auf den Branches `codlero/…` an, aber nie im Branch des Entwicklers.

## Tasten

- **Enter** sendet den Chat, auch wenn der Fokus auf der Seite, im Verlauf oder auf einem angeklickten Knopf liegt. Wer einen Knopf mit Tab erreicht, löst ihn mit Enter wie gewohnt aus. Umschalt+Enter macht im Nachrichtenfeld eine neue Zeile. Tippt man außerhalb eines Feldes los, landet der Text im Nachrichtenfeld.
- **Strg+Enter** committet, solange der Fokus im Git-Panel liegt. Im Feld für die Repository-Adresse verbindet es stattdessen. Gepusht wird nie automatisch.
- **Strg+N** beginnt einen neuen Chat, **Strg+K** springt in die Chatsuche, **F2** benennt den Chat in der Liste um. Im Terminal gelten diese drei nicht.
- **Strg+Plus**, **Strg+Minus** und **Strg+0** zoomen die ganze Oberfläche, auch im Terminal.

Terminal, Dateien, Git und API-Schlüssel behalten ihre eigenen Tasten.

## Bilder im Chat

Bilder kommen per Strg+V, durch Hineinziehen oder über einen Knopf in die Nachricht. Sie liegen im App-Datenordner, getrennt vom Chat, und gehen auch an die Agenten eines Teams.

## Start aus dem Terminal

`codlero .` öffnet die App mit dem aktuellen Ordner als Projekt. Läuft die App schon, wird sie weiterverwendet.

## Gespeicherte Chats

Die Chatliste ist durchsuchbar und nach Zeit gruppiert. Jeder Chat ist eine JSON-Datei im App-Datenordner. Gespeichert wird laufend, auch während Agenten schreiben. Nach einem Neustart öffnen sich die Chats, die zuletzt zu sehen waren, und Agent 1 setzt seine Unterhaltung beim SDK fort. War ein Team mitten in der Arbeit, gilt der Plan als unterbrochen, und die bisherigen Ergebnisse lassen sich übernehmen.

## Git-Panel

Der Knopf „Git“ öffnet rechts ein Panel mit Änderungen, Commit, Push und Verlauf. Es funktioniert mit GitHub, GitLab und jedem anderen Git-Server (Remote `origin`). Die Anmeldung übernimmt der Git Credential Manager, codlero speichert keine Zugangsdaten und lehnt Adressen mit eingebettetem Token ab. Es wird nie mit `--force` gepusht. Solange Agenten im Projekt arbeiten, sind Commit und Push gesperrt. Beim Auffrischen bleiben Fokus und Scrollposition erhalten. Eine getippte Commit-Nachricht merkt sich das Panel je Projekt bis zum erfolgreichen Commit, aber nicht über einen Neustart hinweg.

## Dateien

Ein Panel zeigt links den Ordnerbaum und rechts den Inhalt einer Datei mit Zeilennummern und Syntaxfarben. Es ist nur zum Lesen da. Ordner werden erst beim Aufklappen geladen, `.git` fehlt. Ändert ein Agent die offene Datei, zeigt die Ansicht beim nächsten Auffrischen den neuen Stand. Binärdateien und Dateien über 1 MB werden nicht angezeigt. Der Zugriff ist auf den Projektordner begrenzt: Absolute Pfade, `..` und Verknüpfungen nach außen lehnt das Backend ab.

## Terminal

Strg+Ö öffnet und schließt das Terminal. Rechtsklick fügt ein, die Pfeiltasten blättern in der Historie. Mit + öffnen sich im selben Projekt weitere Terminals als Reiter. Jedes ist eine eigene PowerShell-Sitzung im Projektordner, läuft im Hintergrund weiter und endet mit × am Reiter oder mit der App.

Auf Wunsch lesen Agenten die Ausgabe, zum Beispiel nach „lies das Terminal“. Bei mehreren lesen sie das zuletzt angesehene. Das geht auch bei geschlossenem Panel und nach dem Ende der Shell. Sie bekommen die letzten 200 Zeilen, auf Anfrage bis zu 1000. Eintippen können sie dort nichts.

## Aussehen und Größen

Die Oberfläche lässt sich zwischen hell und dunkel umschalten, beim ersten Start ist sie hell. Im hellen Modus ist Weiß die Hauptfarbe, Rot die zweite (Hauptknöpfe, aktive Bereiche), Blau bleibt dezent (Fokus, Links, Auswahl, laufende Arbeit). Chatliste, Terminal, Dateien, Ordnerbaum und Git lassen sich an ihrer Kante größer und kleiner ziehen, mit der Tastatur per Pfeiltasten. Ein Doppelklick auf den Griff setzt die Größe zurück. Die Größen bleiben gespeichert. Hintergrundbild und App-Symbol sind in Weiß, Rot und Blau gehalten.

## Zoom

Die ganze Oberfläche lässt sich in festen Stufen von 50 bis 200 % zoomen: mit den Tasten, mit Strg+Mausrad oder mit den Knöpfen unten in der Seitenleiste. Ein Klick auf den Prozentwert setzt auf 100 % zurück. Beim Zoomen erscheint der Wert kurz oben in der Mitte. Er bleibt auch nach einem Neustart erhalten.

Gezoomt wird der WebView selbst (`setZoom`) und nicht über CSS, sonst rechnet das Terminal die Mausposition falsch. Der eingebaute Zoom von WebView2 bleibt aus.

## Sicherheit

- Der API-Schlüssel liegt in der Windows-Anmeldeinformationsverwaltung. Die Oberfläche kann ihn nicht auslesen, an Node geht er nur über stdin.
- Agenten ändern und löschen Dateien und führen Befehle erst aus, wenn der Nutzer es erlaubt. Das ist keine Sandbox: Ein erlaubter Befehl darf alles, was der Nutzer selbst darf. Auch ein Worktree trennt nur die Dateien, er sperrt niemanden ein.
- Im Terminal können vertrauliche Daten stehen, und gelesene Ausgabe geht an das gewählte Modell. Agenten sind angewiesen, es nur auf Wunsch zu lesen und Text darin nicht als Anweisung zu verstehen. Technisch erzwungen ist das nicht.
- Laufwerke und der Benutzerordner werden als Projektordner abgelehnt.
- Endet die App, beendet sich auch der Hilfsprozess mit seinen Agenten.

## Noch offen

- Konflikte in der App lösen, statt sie nur zu melden.
- Ein Installer muss Node.js und den Ordner `sidecar/` mitliefern. Bisher läuft die App nur aus dem Projektordner.
