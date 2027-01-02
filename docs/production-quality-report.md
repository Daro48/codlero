# Produktionsqualität von Codlero

**Keine Produktionsfreigabe.** Der vollständige automatisierte Nachweis für den aktuellen Stand fehlt. Eine native Desktop-Sitzung und die Abnahme des zusammengeführten Stands sind offen.

## Prüfstand

codlero/8fd860bd-3640d320-a4 auf bf7d656edd138cd107b204a79266f595c9628d67 inklusive lokaler QA-Dateien. win32 / v24.14.1. UTC 2027-01-02T09:29:23.661Z bis 2027-01-02T09:43:54.665Z. 
QA-001 führt npm test separat aus. Zahlen der Wiederholungen nicht addieren. Cargo nutzt zwei Jobs. Mit --resume fehlende Prüfungen fortsetzen oder einzelne IDs als Argument wiederholen. Übersprungene Fälle zählen nicht als bestanden.

Der npm-Gesamtlauf endete nach der Node-Suite im Sidecar mit denselben beiden Ask-Fehlern wie QA-003. Die Verkettung mit && verhinderte den Rust-Schritt. Für Rust gilt ausschließlich der separate Nachweis QA-004.

## Historische Befunde, getrennt vom aktuellen Lauf

Archiv results-42aaa96.json aus 14b82ed (Basis 42aaa96) – Node 193/195, zwei übersprungen. Sidecar 57/58, UTF-8-Timeout nach 4,37 s.

Archiv aus 8bb682a.

Geprüfter HEAD 05b5288 am 01.01.2027, Windows, Node 24.14.1. Archiv in tests/production-e2e/results-8bb682a.json. Die Wiederholung zählt nicht zusätzlich.

ID | Szenario | Befehl | Status | Ergebnis | Nachweis
--- | --- | --- | --- | --- | ---
QA-001 | Gesamtlauf | npm test | FAIL | Sidecar 57/58, große UTF-8-Datei mit langer Zeile und Abschnittsgrenzen nach 5,26 s mit ERR_SCRIPT_EXECUTION_TIMEOUT abgebrochen | ask-reader.test.mjs:45
QA-002 | Node | node --test tests/*.test.ts | PASS | 188/190 bestanden, Browser-Streaming mit Freigaben und schmale Panels bei 200 % übersprungen | Archiv QA-002

Rust, Monaco-Worker, Webbuild, Tauri-Build und Desktopbetrieb sind im Archiv unbelegt.

## Ergänzende Befunde

Historischer Performancebericht aus codlero/8fd860bd-dfe9ccea-a1 (e7a5fea), docs/production-performance.md, PERF-001 bis 003 unter paralleler Last. Bei 3.000 Tabs sank der Median der Folgestarts von 12,26 auf 2,13 ms. Der Erststart stieg von 12,37 auf 58,99 ms und RSS von 67.203.072 auf 72.048.640 Bytes. Gemischte Tabnamen benötigten 5,90 statt 651,82 ms.

Historischer Fehler PERF-013 (FAIL) – Bei fehlgeschlagener Abmeldung verliert das Frontend den Namen des Dateiwächters. Ein verbleibender Watcher ist unbestätigt. PERF-015 bis 017 (NOT_RUN) – PTY-Prozessbaum, Desktop-Profiling und echter Absturz mit WebView-Speicher blieben offen.

P1 – Dateiwächter und UTF-8-Timeout unter Last nachprüfen. Ein einzelner erfolgreicher Wiederholungslauf schließt den Fehler nicht aus. P2 – Erststart und Speicher erneut messen.

## Bewertung der vorliegenden Änderungen

Der aktuelle Performancebericht (PERF-018 bis 022) misst bei zwölf Node-Prozessen eine erste Wiederherstellung von 3,50 statt 40,48 ms und Folgeläufe von 2,40 statt 18,41 ms. Vor der Speicherbereinigung lag der RSS-Zuwachs 159.744 Bytes höher. Die 23 Wiederherstellungstests und die simulierte Worker-Freigabe belegen keine native Speichergrenze.

P0 – In sidecar/host.mjs:553 wird result.error?.message direkt weitergereicht. Der historische Bericht a34d479 (SEC-010) und der aktuelle Quelltext zeigen damit ein Risiko für die Ausgabe vertraulicher Fehlerdetails. Ein konkreter Datenabfluss ist nicht belegt. Vor Freigabe Fehlerausgabe begrenzen und mit sensiblen Testwerten prüfen. Die parallelen Sicherheitsänderungen sind hier nicht enthalten.

P0 – Die Tests zur Ask-Isolation (sidecar/codex.test.mjs:103) und zum Wechsel zwischen Arbeit und Ask (sidecar/host.test.mjs:88) scheiterten. Werkzeugumfang und erwartete Freigaben abgleichen. Das allein belegt keinen unbefugten Schreibzugriff. Der Test der großen UTF-8-Datei mit langer Zeile bestand in diesem Lauf. Spätere Änderungen anderer Arbeitskopien sind davon ausgenommen.

Die Browser-Vorläufe unter results-*.json dokumentieren Anpassungen am Testtreiber für Panelbelegung, offene Dialoge, Ordnerauswahl und Windows-Zeilenenden. Für QA-006 zählt der letzte Lauf in results.json.

## Bestätigter Umfang

Die Node-Suite prüfte reale Dateizugriffe mit rund 2,4 MB UTF-8-Daten und simulierter Revisionskontrolle. Sie deckt externe Konflikte, späte Speicherantworten, einmalige Terminalfreigabe, ungespeicherte Eingaben und Tab- und Positionswiederherstellung unter Windows ab. Ein Neustart mit Entwurfsrettung bleibt offen.

TypeScript und der Vite-Produktionsbuild liefen erfolgreich.

Edge/Chromium prüfte bei 1600×1000 und 800×600 Projektwechsel, Speichern und echte Monaco-TypeScript-Diagnosen vor, während und nach einem Syntaxfehler. Der Test ergänzt den IDE-Treiber im Speicher. Tauri und die Erkennung externer Sprachserver sind simuliert.

Tauri erzeugte den Release-Build ohne Installationspaket. Ein Starttest steht aus.

## Prüfnachweise

| ID | Szenario | Befehl | Status | Ergebnis | Nachweis |
|---|---|---|---|---|---|
| QA-001 | Gesamtlauf | npm test | FAIL | ℹ tests 242 / ℹ pass 239 / ℹ fail 0 / ℹ cancelled 0 / ℹ skipped 3 / ℹ todo 0 / ℹ tests 76 / ℹ pass 74 / ℹ fail 2 / ℹ cancelled 0 / ℹ skipped 0 / ℹ todo 0 | [Rohdaten](../tests/production-e2e/results.json) · 2027-01-02T09:43:54.601Z · Exit 1 · ✔ nested jsconfig reports JS, config and syntax errors (588.1669ms) · ✖ Ask startet isoliert und verweigert Arbeitswerkzeuge und Freigaben (4.4546ms) · ✖ Cursor trennt Arbeit, Ask und erneute Arbeit (13.5323ms) · ✖ failing tests: · ✖ Ask startet isoliert und verweigert Arbeitswerkzeuge und Freigaben (4.4546ms) · AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal: · ✖ Cursor trennt Arbeit, Ask und erneute Arbeit (13.5323ms) · AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: · at async startSubtestAfterBootstrap (node:internal/test_runner/harness:358:3) { · generatedMessage: true, · code: 'ERR_ASSERTION', · actual: true, · expected: false, · operator: 'strictEqual', · diff: 'simple' · } |
| QA-002 | Node separat | node --test tests/*.test.ts | PASS | ℹ tests 242 / ℹ pass 239 / ℹ fail 0 / ℹ cancelled 0 / ℹ skipped 3 / ℹ todo 0 | [Rohdaten](../tests/production-e2e/results.json) · 2027-01-02T09:42:48.939Z · Exit 0 · ﹣ Agenten, Streaming und getrennte Freigaben im Browser (0.8081ms) # SKIP · ﹣ Schmale Panels mit IPC-Testdaten bei 200 % (0.216ms) # SKIP · ﹣ compare framework defaults with installed TypeScript and real declarations (0.2126ms) # Install fixture dependencies with npm install --prefix tests/fixtures/frameworks --ignore-scripts --no-package-lock |
| QA-003 | Sidecar separat | npm test --prefix sidecar | FAIL | ℹ tests 76 / ℹ pass 74 / ℹ fail 2 / ℹ cancelled 0 / ℹ skipped 0 / ℹ todo 0 | [Rohdaten](../tests/production-e2e/results.json) · 2027-01-02T09:30:39.766Z · Exit 1 · ✖ Ask startet isoliert und verweigert Arbeitswerkzeuge und Freigaben (5.2918ms) · ✖ Cursor trennt Arbeit, Ask und erneute Arbeit (41.4681ms) · ✖ failing tests: · ✖ Ask startet isoliert und verweigert Arbeitswerkzeuge und Freigaben (5.2918ms) · AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal: · ✖ Cursor trennt Arbeit, Ask und erneute Arbeit (41.4681ms) · AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: · at async startSubtestAfterBootstrap (node:internal/test_runner/harness:358:3) { · generatedMessage: true, · code: 'ERR_ASSERTION', · actual: true, · expected: false, · operator: 'strictEqual', · diff: 'simple' · } |
| QA-004 | Rust separat | cargo test --manifest-path src-tauri/Cargo.toml | PASS | test result: ok. 79 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 9.07s / test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s / test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s / Finished `test` profile [unoptimized + debuginfo] target(s) in 2m 40s | [Rohdaten](../tests/production-e2e/results.json) · 2027-01-02T09:37:41.457Z · Exit 0 |
| QA-005 | TypeScript und Vite | npm run build | PASS | ✓ built in 2.93s | [Rohdaten](../tests/production-e2e/results.json) · 2027-01-02T09:29:29.990Z · Exit 0 |
| QA-006 | Edge/Chromium, echter TS-Worker, simulierte Tauri-IPC | node tests/production-e2e/browser.mjs | PASS | OK 1600,1000 ts.worker bestätigt / OK 800,600 ts.worker bestätigt | [Rohdaten](../tests/production-e2e/results.json) · 2027-01-02T09:34:15.569Z · Exit 0 |
| QA-007 | Tauri Release ohne Bundle | npm run tauri -- build --no-bundle | PASS | ✓ built in 3.59s / Finished `release` profile [optimized] target(s) in 4m 50s | [Rohdaten](../tests/production-e2e/results.json) · 2027-01-02T09:42:44.126Z · Exit 0 |
| QA-008 | Native Desktop-Sitzung | Release-EXE interaktiv prüfen | NOT_RUN | WebView, IPC und PTY gemeinsam offen | QA-006 simuliert Tauri |

## Weitere Arbeitsstände

Für die parallel bearbeiteten Sicherheitsänderungen liegt hier keine gemeinsame Abnahme vor. PTY-Prozessbaum, native WebView und Dateiwächter nach Projektwechsel sind ungeprüft. Importstatus belegt nur die Übernahme der Tabellen. Die jeweiligen Prüfumgebungen und Revisionen stehen im verlinkten Original.

| ID | Szenario | Befehl | Status | Ergebnis | Nachweis |
|---|---|---|---|---|---|
| QA-009 | Import performance | node scripts/production-report.mjs | PASS | 22 Tabellenzeilen übernommen | docs/production-performance.md |
| PERF-001 | Sitzungsstart mit 3.000 Tabs | A | PASS | 3.000 Pfade in allen Läufen. Erster Aufruf 12,37 → 58,99 ms, Median der drei Folgeaufrufe 12,26 → 2,13 ms | ProjectState.restore, Messreihe unten ([performance](production-performance.md)) |
| PERF-002 | Prozessspeicher | A | PASS | RSS am Ende 67.203.072 → 72.048.640 Bytes. Kein Nachweis einer Speicherersparnis | process.memoryUsage().rss ([performance](production-performance.md)) |
| PERF-003 | Gemischte Tabnamen | B | PASS | 651,82 → 5,90 ms bei identischen Titeln | production-performance, Labels ms old/new ([performance](production-performance.md)) |
| PERF-004 | Nur identische Basenamen | B mit ausschließlich index.ts | PASS | 2,26 → 2,27 ms, praktisch unverändert | Erster Lauf vor Umstellung des Testdatensatzes ([performance](production-performance.md)) |
| PERF-005 | Einzelfenster und Split | B | PASS | Aus 3.000 Tabs ein oder zwei verschiedene Ladeziele, identische Auswahl dedupliziert | Large session, visible und src/editor.ts render ([performance](production-performance.md)) |
| PERF-006 | Modell- und Listenerfreigabe | B | PASS | Freigabebedingungen, geteilte und fremde Modelle, Fokus-Fallback, vier entfernte Fokus-Listener | editor-engine, editor-ui, production-performance ([performance](production-performance.md)) |
| PERF-007 | Neustart ohne Aufräumen, Projekttrennung | B | PASS | Neue Store-Instanz liest denselben Speicher, anderes Projekt bleibt leer, veralteter Schreibversuch abgewiesen | production-recovery, Restart ([performance](production-performance.md)) |
| PERF-008 | Version gleich oder geändert | B | PASS | Gleiche Revision nur im Puffer, abweichende Revision und eigene Änderungen geschützt, null automatische Schreibaufrufe | Same revision, editor-documents ([performance](production-performance.md)) |
| PERF-009 | Speicherfehler und große Entwürfe | B | PASS | Quota, defektes JSON, sensible Beispiele, 1 MiB ASCII abgelehnt. Schreibfehler erhält Änderungen | production-recovery ([performance](production-performance.md)) |
| PERF-010 | Windows-Pfade und Wechsel | B | PASS | Laufwerksbuchstabe normalisiert, Ordnerschreibung getrennt, relative Ausbrüche abgewiesen | Restart, editor-engine, editor-documents ([performance](production-performance.md)) |
| PERF-011 | Editorregressionen | B | PASS | Zweimal 26 von 26, 5.423,94 und 3.589,03 ms | node --test, jeweils Exit 0 ([performance](production-performance.md)) |
| PERF-012 | Produktion | npm.cmd run build | PASS | Zweimal Exit 0, Vite-Phase 17,05 und 21,68 s, je 1.352 Module | tsc und vite build, Warnungen unten ([performance](production-performance.md)) |
| PERF-013 | Dateiwächter bei Abmeldefehler | C | FAIL | Frontend verwirft den bisherigen Namen auch im Fehlerfall. Ob ein Watcher übrig bleibt, ist offen | src/files.ts:367–375, src-tauri/src/file_watch.rs:349 ([performance](production-performance.md)) |
| PERF-014 | Windows-Prozessaufnahme | D | PASS | 1 Codlero ohne sichtbaren Elternprozess, 58 conhost und 17 node mit sichtbarem Elternprozess | Gruppierte CIM-Abfrage, keine Prozesse beendet ([performance](production-performance.md)) |
| PERF-015 | PTY-Prozessbaum nach Abbruch | E | NOT_RUN | Keine isolierte gestartete Desktop-Testsitzung, keine Zuordnung über die Momentaufnahme möglich | src-tauri/src/terminal.rs:113–135 ([performance](production-performance.md)) |
| PERF-016 | WebView-Kaltstart, Dateilatenz, Speicher und Worker | E | NOT_RUN | Kein Desktop-Profiling. Node-Werte erfassen weder WebView noch Rust | src/editor.ts load, src/editor-monaco-workers.ts ([performance](production-performance.md)) |
| PERF-017 | Echter Absturz mit persistentem WebView-Speicher | E | NOT_RUN | Nur Neustart im Speicheradapter getestet | PERF-007 ([performance](production-performance.md)) |
| PERF-018 | Erste Wiederherstellung und Folgeläufe | F | PASS | Je 12 Prozesse, erster Median 40,48 → 3,50 ms, Folgewerte 18,41 → 2,40 ms | Messreihe F ([performance](production-performance.md)) |
| PERF-019 | Speicherzuwachs in Node | F | PASS | RSS +159.744 Bytes mehr vor GC, Heap nach GC 22.468 Bytes weniger | Differenzen der Mediane F ([performance](production-performance.md)) |
| PERF-020 | Konflikt beim Schließen und Projektwechsel | G | PASS | 23/23, 1.943,60 ms, einschließlich erneuter Invalidierung und 20 Entwurfswechsel | production-recovery, Exit 0 ([performance](production-performance.md)) |
| PERF-021 | Modellfreigabe und Worker mit Testdoubles | H | PASS | 20 Freigaben, 21 Terminierungen, kein doppeltes Beenden | Node-Ausgabe released 20, stopped 21 ([performance](production-performance.md)) |
| PERF-022 | Dateiwächter nach wiederholtem Wechsel | C, E | NOT_RUN | Keine Laufzeitprüfung der Abmeldung oder doppelter Ereignisse | PERF-013 ist ein statischer Befund ([performance](production-performance.md)) |
| QA-010 | Import security | node scripts/production-report.mjs | BLOCKED | Bericht fehlt | docs/production-security.md |

## Prioritäten und erneute Gesamtprüfung

- P0 – Fehler oder Blockaden klären und erneut prüfen (QA-001, QA-003). Fehlende Fachnachweise nach der Zusammenführung ergänzen.
- P1 – Übersprungene Fälle anhand der Rohdaten bewerten. In der Windows-EXE zwei gleichnamige Dateien in verschiedenen Projekten öffnen, während des Speicherns wechseln, Terminalziel prüfen, extern ändern und nach Neustart den ungespeicherten Entwurf vergleichen. Keine fremden Schreibzugriffe oder Prozessstarts zulassen.
- Nach Zusammenführung aller drei Arbeitsstände die Abhängigkeiten aus beiden Lockdateien installieren, beide Fachberichte aktualisieren und im Projektordner zuerst `node scripts/production-check.mjs`, auch bei Fehlern anschließend `node scripts/production-report.mjs` ausführen. Neue Revision, Zeitstempel, Skip-Gründe und Desktop-Protokoll vor Freigabe prüfen. Dieser Bericht beansprucht keine gemeinsame Abnahme.
