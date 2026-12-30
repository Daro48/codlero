# Codlero · Architektur der IDE und Prüfgrenzen

Grundlage ist die Arbeitskopie von Agent 11 auf `6c8266b` mit Monaco-Grundlage und den QA-Dateien aus `9a5f604`. Die neue IDE ist noch nicht zusammengeführt. Die folgenden Bestandsabläufe sind im Quellcode nachvollzogen. Die Teamnummern in der Zielarchitektur stammen aus der ursprünglichen Abstimmung.

## Bestehende Anwendung

`index.html` lädt die frühe Themeauswahl sowie `theme.ts`, `zoom.ts` und `main.ts`. Die Anwendung verwendet DOM-Elemente, TypeScript, Vite und Tauri. `main.ts` hält die Chatobjekte, laufende Aufträge, Speicherzeitgeber, die Liste der sichtbaren Bereiche und den aktiven Bereich. `pane.ts` erzeugt einen Bereich aus `#pane-template`. Ein Klick oder Fokuswechsel aktiviert ihn. `addPane` fügt rechts daneben einen unabhängigen Chat ein. Das Wechseln des aktiven Bereichs darf weder einen Auftrag abbrechen noch einen Entwurf verschieben.

* Beim Start registriert `start` den Tauri-Listener für `agent-event`, lädt `list_chats` und stellt die gespeicherten Bereiche mit `restorePanes` wieder her. Ohne wiederhergestellte Bereiche wird das letzte Projekt mit `inspect_project` geprüft. `codlero.panes`, `codlero.chat` und `codlero.project` speichern Auswahl und Zuordnung im Browser. Die Verläufe selbst laufen über `load_chat` und `save_chat`. Bei `pagehide` werden ausstehende Chat-Speicherungen angestoßen.
* Agentenaufträge laufen über Tauri mit `send_message`, `answer_agent` und `cancel_agent`. Für Teams kommen `prepare_team` und `finish_team` hinzu. `handleEvent` verarbeitet Agentenereignisse, Anmeldestatus und Prozessende. Freigaben gehören zum jeweiligen Auftrag. Cursor und Codex verwenden die bestehende Sidecar-Anbindung. Die IDE-Ereignisse sollen diesen Weg nicht verändern.
* `open-project.ts` registriert zuerst den Listener und arbeitet dann `take_project_to_open` seriell ab. `openProject` prüft den Pfad, behält bei identischem Projekt den Chat und erzeugt bei vorhandenem Verlauf oder Auftrag für ein anderes Projekt einen neuen Chat mit den gewählten Agenten. Bei einem leeren Chat wechselt die Zuordnung direkt.
* `activate → renderActive` aktualisiert Terminal und gemeinsame Bedienung. Explorer, Git und Terminal lesen das Projekt über eine Funktion. Der bisherige Explorer verwendet `list_dir` und `read_file` mit eigener Vorschau. Die alten Panels überspringen Aktualisierungen im ausgeblendeten Zustand. Git berücksichtigt laufende Aktionen und die Nummer der Anfrage. Das Terminal wählt Sitzungen projektbezogen und gibt beim Entfernen unter anderem xterm und Markierungen frei.
* `ui-layout.ts` synchronisiert Sichtbarkeit und ARIA-Zustände. `ui-resize.ts` misst den tatsächlich sichtbaren Bereich und speichert Größen in `codlero.size.*`. `theme.ts` setzt `data-theme`, speichert `codlero.theme` und sendet `codlero-theme`. `zoom.ts` steuert den WebView über eine Warteschlange und speichert `codlero.zoom`.

## Zielarchitektur nach Zusammenführung

Alle Factories lesen denselben dynamischen Kontext `{projectPath: () => active.chat.projectPath}`. Der Projektpfad bezeichnet die Wurzel. Dokumentpfade einschließlich `oldPath` sind projektbezogen und verwenden Schrägstriche. Monaco verwendet intern Datei-URIs. Positionen im Ereignisvertrag beginnen bei 1.

| Chat und Teamnummer | Modul und Übergabe | Verantwortung |
|---|---|---|
| 1 · #24, #25 | `files.ts` mit `createFilesPanel(#files-panel, context)` | `toggle`, `refresh`, Dateibaum, Watcher-Brücke. Rust prüft Dateioperationen und Revisionen. |
| 2 · #26, #27 | `editor.ts` mit `createEditor(#ide-editor, context)` | `refresh`, `layout`, `save`, `saveAll`, `dispose`. Lokale Monaco-Worker, Modelle, Tabs und Split-Ansichten. |
| 3 · #28 | `project-search.ts` mit `createProjectSearch(#ide-search, context)` | `open(replace?)`, `refresh`, `dispose`. Treffer per Tauri-Channel, Vorschau und revisionsgeprüftes Ersetzen. |
| 3 · #29 | `language-service.ts` mit `createLanguageService(context)` und `problems.ts` mit `createProblemsPanel(#ide-problems, context)` | Jeweils `refresh`, `dispose`. Sprachdienste, Diagnosen, Navigation. |
| 4 · #30, QA durch Agent 11 | `main.ts`, `ide-integration.ts`, Layout, Status und Tastatur | Zentrale Instanziierung, Projektwechsel, Sichtbarkeit, Größen und Schließen. QA prüft die Verträge unabhängig. |

### Ereignisse auf window

| CustomEvent | Felder in detail zusätzlich zu projectPath und path | Erwartete Wirkung |
|---|---|---|
| `codlero:open-file` | optional line, column | Explorer, Suche oder Problem aktiviert das Dokument. Auch aus Chatfokus wird der Editor sichtbar. |
| `codlero:editor-active` | line, column, language, dirty | Statusleiste und aktives Dokument aktualisieren. |
| `codlero:file-changed` | kind, optional oldPath | Explorer überträgt das Tauri-Ereignis einmal. Dokumente, Treffer und Diagnosen abgleichen. |
| `codlero:file-saved` | keine | Nach erfolgreichem Schreiben Revision und Änderungszustand abgleichen. |
| `codlero:diagnostics` | items mit line, column, severity, message | Liste pro Datei ersetzen. Leere Liste entfernt alte Meldungen. Schweregrade sind error, warning und info. |

### Lebenszyklus und Konflikte

Beim Projektwechsel auch verborgene IDE-Module aktualisieren. Die Explorer-Brücke wechselt `watch_project` und `unwatch_project`. Verspätete Ergebnisse müssen zur Wurzel und zum aktuellen Auftrag passen. Diagnosezähler dürfen keine fremden Projekte einbeziehen. Ungespeicherte Dokumente bleiben dem ursprünglichen Projekt zugeordnet. Beim Schreiben liefert `read_file` die Ausgangsrevision für `write_file({projectPath,path,text,expectedRevision})`. Bei `REVISION_CONFLICT:` lokale Änderungen bewahren und keinen Speichererfolg signalisieren.

Nach Sichtbarkeits- und Größenänderungen muss Monaco neu messen können. Beim Abbau Listener, Beobachter, ausstehende Suchaufträge, Provider und Modelle freigeben. Geteilte Modelle erst nach der letzten Ansicht freigeben. Vor dem Schließen über ungespeicherte Änderungen entscheiden. Der Explorer hat im bestehenden Vertrag kein `dispose`.

Strg+S gehört zum Editor, Strg+Umschalt+S zur zentralen Speicherung aller Dokumente. Strg+F/H bleibt lokal, Strg+Umschalt+F/H öffnet die Projektsuche bzw. Ersetzen. F2/F12 bleiben im Editor. Chat-, Terminal- und Panel-Eingaben dürfen keine zweite Aktion auslösen. Die Prüfgrenzen und der Ablauf für den zusammengeführten Stand stehen im [Prüfbericht](ide-test-report.md).
