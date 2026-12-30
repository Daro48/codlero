# IDE-Prüfbericht vom 30.12.2026

**Teilprüfung bestanden. Die Gesamtintegration ist offen.** Agent 11, Arbeitskopie `codlero/74ab03ec-6207d149-a11` auf `6c8266b`. Die drei QA-Dateien aus `9a5f604` fehlten und wurden übernommen. Der frühere Lauf mit 119 bestandenen Frontendtests dient nur als Vergleich. Der aktuelle Stand enthält bereits die Monaco-Grundlage.

## Umgebung und erneuter Lauf

Windows NT 10.0.26300, Node 24.14.1, Cargo 1.101.0, Edge 159.0.4402.78 im Headless-Modus. Installation aus den vorhandenen Lockdateien mit `npm.cmd ci --ignore-scripts --no-audit` und `npm.cmd ci --prefix sidecar --ignore-scripts --no-audit`.

| Befehl | Ergebnis |
|---|---|
| `node --test "tests/*.test.ts"` | 133 Tests, 128 bestanden, 0 fehlgeschlagen, 5 übersprungen |
| `node_modules\.bin\tsc.cmd --noEmit` | Erfolgreich |
| `npm.cmd test --prefix sidecar` | 46 bestanden, 0 Fehler, einschließlich Teamkommunikation und Terminalwerkzeug |
| `cargo test --locked --manifest-path src-tauri/Cargo.toml` | 44 bestanden, 0 Fehler, 0 ignoriert |
| `node scripts/ide-browser.mjs` | Edge bei 1600 × 1000 und 800 × 600 jeweils erfolgreich, beide Größen nach der Bereinigungskorrektur zweimal wiederholt |

Die fünf Auslassungen betreffen den gemeinsamen Container-Test und die Factories für Editor, Suche, Sprachdienst und Probleme. Die bisherigen HTML-IDs einschließlich #files-panel, der tatsächlich vorhandene createFilesPanel-Aufruf, die Tastaturabgrenzung von Chat und Zoom sowie die Zoomstufen bestanden.

Edge verwendet Vite, getrennte temporäre Profile und simulierte Tauri-Aufrufe. Geprüft wurden zwei Chatbereiche mit getrennten Entwürfen, Enter außerhalb des Chats, Strg+S im Chat, Terminalstart und Speicherkürzel im Terminal ohne Schreib- oder Sendeauftrag, Git-Zweig und geänderte Datei, Explorer-Dateizeile mit Klick und Doppelklick, beide Themes, Zoomwerte von 50 bis 200 Prozent mit Reset sowie Seitenleistenbreite einschließlich Wiederherstellung am neu erzeugten Größenregler und Reset. Die Größenangaben sind Fensterparameter. Die physische Skalierung der nativen WebView bleibt offen.

## Lesender Abgleich der getrennten Arbeitsstände

Die Branches tragen jeweils das Präfix `codlero/`. Kein verfügbarer lokaler Branch enthielt die fünf geprüften Stände gemeinsam. Der Abgleich belegt die Schnittstellen im Quelltext, die Ereignisfolge muss nach der Zusammenführung ausgeführt werden.

| Branch und Stand | Befund |
|---|---|
| 74ab03ec-6a9131f9-a10 / 7f2984a | #ide-editor, #ide-search, #ide-problems und #files-panel vorhanden. Zentrale Aufrufer übergeben den dynamischen Kontext. bindIdeKeys behandelt Strg+Umschalt+S über saveAll und nimmt das Terminal aus. |
| 9776622c-c54fcadb-a8 / 1ec474c | createFilesPanel(root, context) mit refresh und toggle. Öffnen per codlero:open-file und Weiterleitung des Watchers als codlero:file-changed. |
| 370244f3-d4c6c4c3-a9 / cd07244 | createEditor(root, context) mit refresh, layout, save, saveAll, dispose. Lokaler Handler am Editor für Strg+S. Öffnen und externe Änderungen werden empfangen, codlero:editor-active und codlero:file-saved gesendet. |
| f3355217-d1a7e4ca-a8 / 745a596 | createProjectSearch(root, context) mit open(replace?), refresh und dispose. Treffer öffnen mit Position. Suche berücksichtigt Editorstatus und Speicherereignisse und meldet Änderungen nach Ersetzung. |
| f3355217-d1a7e4ca-a9 / 8c5da48 | createLanguageService(context) und createProblemsPanel(root, context) mit refresh und dispose. codlero:diagnostics überträgt Dateimeldungen. Probleme navigieren per codlero:open-file. |

Die [Architekturbeschreibung](ide-architecture.md) enthält Felder und Zuständigkeiten der CustomEvents.

## Fehler und Grenzen

Kein reproduzierbarer Produktfehler im ausgeführten Umfang. Bei einer Wiederholung meldete das QA-Skript nach beiden erfolgreichen Fensterprüfungen EPERM beim Löschen des Edge-Profils. Asynchrone Bereinigung mit Wiederholungen ergänzt und altes Testprofil entfernt. Agent 10 war beim Hinweis bereits inaktiv.

Der Browser übersprang ide-keys, Editor, Projektsuche, Probleme, Sprachdienst und zentrale IDE-Integration. Die lokale Explorer-Version hat noch die bisherige Vorschau. Die Sidecar-Tests decken keine zwei live laufenden Agenten in der Desktop-App ab. Ein nativer Schließversuch ist laut Agent 10 besonders zu prüfen, da die Berechtigung core:window:allow-destroy fehlt und ein zweiter Versuch über das Fensterkreuz vorgesehen ist.

## Abschlussprüfung nach Zusammenführung

1. In PowerShell `$env:IDE_REQUIRE_ALL = "1"` setzen und alle fünf Befehle der Ergebnistabelle erneut ausführen. Der zusätzliche Vertragstest benennt fehlende Module. Alle Factories und Container müssen geprüft sein. Browserprotokoll auf SKIP prüfen. Zusätzlich `npm.cmd run build` ausführen.
2. Im Browser die bisher übersprungenen Pfade auswerten. Explorer und Treffer müssen den Editor mit richtiger Datei und Position öffnen. Zwei schmutzige Tabs anlegen, externe Änderung auslösen, lokale Eingabe bewahren. Strg+S außerhalb darf kein Dokument schreiben. Zentrales Strg+Umschalt+S muss beide genau einmal schreiben, lokales Strg+S nur das aktive Dokument. Speicherereignisse, Status, Fokusmodi, Vorschau und Abbruch der Ersetzung, Diagnosezahl, Navigation, fremde Diagnosen und Leeren der Liste prüfen. TypeScript-Worker und Modellzahl über fünf Wechsel A–B–A kontrollieren.
3. In der Tauri-App mit zwei Wegwerfprojekten echte Watcher, Umbenennen, Löschen, Revisionskonflikt, ungespeicherten Projektwechsel und Schließen mit Abbrechen, Speichern und Verwerfen prüfen. Bei Konflikten darf kein Erfolg gemeldet werden. Ersetzung in geschlossener Datei bestätigen und Inhalt auf Datenträger prüfen. Offene oder inzwischen geänderte Dateien schützen.
4. Vervollständigung, Hover, Definition, Umbenennen und Diagnosen mit echtem Sprachserver prüfen. Bei Wechsel und Ende auf verspätete Ergebnisse, doppelte Listener, verbleibende Watcher, Provider, Worker, Prozesse und geteilte Modelle achten.
5. Zwei laufende Chats mit Agentenmeldungen und Freigaben parallel zu echtem Terminal und Git-Status bedienen. Fokus und Tastatureingaben je Bereich prüfen. Native Zoomstufen über Tasten, Rad und Schaltflächen anhand sichtbarer Größenänderung prüfen. Nach Neustart Zoom, Theme, Panelgrößen und Monaco-Layout in beiden Fenstergrößen kontrollieren.
