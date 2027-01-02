# Editor – Performance und Wiederherstellung

Windows, PowerShell, Node 24.14.1, Vite 8.4.6. Ausgangspunkt war die aktuelle Arbeitskopie vor der dateiweisen Übernahme aus 0b3460e. Die Messungen liefen unter paralleler Last. Zeiten sind Einzelbeobachtungen ohne garantierte Schwellenwerte.

ID | Szenario | Befehl | Status | Ergebnis | Nachweis
--- | --- | --- | --- | --- | ---
PERF-001 | Sitzungsstart mit 3.000 Tabs | A | PASS | 3.000 Pfade in allen Läufen. Erster Aufruf 12,37 → 58,99 ms, Median der drei Folgeaufrufe 12,26 → 2,13 ms | ProjectState.restore, Messreihe unten
PERF-002 | Prozessspeicher | A | PASS | RSS am Ende 67.203.072 → 72.048.640 Bytes. Kein Nachweis einer Speicherersparnis | process.memoryUsage().rss
PERF-003 | Gemischte Tabnamen | B | PASS | 651,82 → 5,90 ms bei identischen Titeln | production-performance, Labels ms old/new
PERF-004 | Nur identische Basenamen | B mit ausschließlich index.ts | PASS | 2,26 → 2,27 ms, praktisch unverändert | Erster Lauf vor Umstellung des Testdatensatzes
PERF-005 | Einzelfenster und Split | B | PASS | Aus 3.000 Tabs ein oder zwei verschiedene Ladeziele, identische Auswahl dedupliziert | Large session, visible und src/editor.ts render
PERF-006 | Modell- und Listenerfreigabe | B | PASS | Freigabebedingungen, geteilte und fremde Modelle, Fokus-Fallback, vier entfernte Fokus-Listener | editor-engine, editor-ui, production-performance
PERF-007 | Neustart ohne Aufräumen, Projekttrennung | B | PASS | Neue Store-Instanz liest denselben Speicher, anderes Projekt bleibt leer, veralteter Schreibversuch abgewiesen | production-recovery, Restart
PERF-008 | Version gleich oder geändert | B | PASS | Gleiche Revision nur im Puffer, abweichende Revision und eigene Änderungen geschützt, null automatische Schreibaufrufe | Same revision, editor-documents
PERF-009 | Speicherfehler und große Entwürfe | B | PASS | Quota, defektes JSON, sensible Beispiele, 1 MiB ASCII abgelehnt. Schreibfehler erhält Änderungen | production-recovery
PERF-010 | Windows-Pfade und Wechsel | B | PASS | Laufwerksbuchstabe normalisiert, Ordnerschreibung getrennt, relative Ausbrüche abgewiesen | Restart, editor-engine, editor-documents
PERF-011 | Editorregressionen | B | PASS | Zweimal 26 von 26, 5.423,94 und 3.589,03 ms | node --test, jeweils Exit 0
PERF-012 | Produktion | npm.cmd run build | PASS | Zweimal Exit 0, Vite-Phase 17,05 und 21,68 s, je 1.352 Module | tsc und vite build, Warnungen unten
PERF-013 | Dateiwächter bei Abmeldefehler | C | FAIL | Frontend verwirft den bisherigen Namen auch im Fehlerfall. Ob ein Watcher übrig bleibt, ist offen | src/files.ts:367–375, src-tauri/src/file_watch.rs:349
PERF-014 | Windows-Prozessaufnahme | D | PASS | 1 Codlero ohne sichtbaren Elternprozess, 58 conhost und 17 node mit sichtbarem Elternprozess | Gruppierte CIM-Abfrage, keine Prozesse beendet
PERF-015 | PTY-Prozessbaum nach Abbruch | E | NOT_RUN | Keine isolierte gestartete Desktop-Testsitzung, keine Zuordnung über die Momentaufnahme möglich | src-tauri/src/terminal.rs:113–135
PERF-016 | WebView-Kaltstart, Dateilatenz, Speicher und Worker | E | NOT_RUN | Kein Desktop-Profiling. Node-Werte erfassen weder WebView noch Rust | src/editor.ts load, src/editor-monaco-workers.ts
PERF-017 | Echter Absturz mit persistentem WebView-Speicher | E | NOT_RUN | Nur Neustart im Speicheradapter getestet | PERF-007

PERF-018 | Erste Wiederherstellung und Folgeläufe | F | PASS | Je 12 Prozesse, erster Median 40,48 → 3,50 ms, Folgewerte 18,41 → 2,40 ms | Messreihe F
PERF-019 | Speicherzuwachs in Node | F | PASS | RSS +159.744 Bytes mehr vor GC, Heap nach GC 22.468 Bytes weniger | Differenzen der Mediane F
PERF-020 | Konflikt beim Schließen und Projektwechsel | G | PASS | 23/23, 1.943,60 ms, einschließlich erneuter Invalidierung und 20 Entwurfswechsel | production-recovery, Exit 0
PERF-021 | Modellfreigabe und Worker mit Testdoubles | H | PASS | 20 Freigaben, 21 Terminierungen, kein doppeltes Beenden | Node-Ausgabe released 20, stopped 21
PERF-022 | Dateiwächter nach wiederholtem Wechsel | C, E | NOT_RUN | Keine Laufzeitprüfung der Abmeldung oder doppelter Ereignisse | PERF-013 ist ein statischer Befund

## Änderungen und Grenzen

PERF-001 bis PERF-017 stammen aus e7a5fea. PASS bei Zeit- und Speichermessungen bezeichnet eine erfolgreiche Messung. Die früheren Builds wurden in dieser Kopie nicht wiederholt. Beim Schließen konnte eine externe Löschung während eines weiteren Dialogs die Monaco-Version unverändert lassen. Die Freigabe berücksichtigt jetzt auch Invalidierungen, Bearbeitungen, Konflikt- und Fehlerzustand. Der Test prüft die Änderung der Freigabekennung, der echte Fensterdialog bleibt ungeprüft.

Die Wiederherstellung filtert und gruppiert Tabs mit Sets. Die Leiste verwendet vorberechnete Pfadsuffixe und überspringt unveränderte Darstellungen. Beim ersten Aufbau entstehen weiterhin DOM-Knoten für alle Tabs. Sichtbare Pfade steuern das Laden. Veraltete Leseantworten werden verworfen, laufende IPC-Aufrufe bleiben bestehen. Beim Ausblenden werden saubere, fehlerfreie und inaktive Modelle einschließlich Listener freigegeben. Damit kann der Monaco-Undo-Verlauf nach dem Speichern und Tabwechsel entfallen. Tabstatus und Positionen bleiben projektbezogen im Speicher. Konflikte, Fehler, laufende Vorgänge und Änderungen verhindern die Freigabe. Gemeinsame Sprachworker bleiben unter Monaco-Verwaltung und werden beim endgültigen pagehide beendet.

◇ öffnet die lokalen Entwürfe. Sichern ist eine freiwillige einmalige Momentaufnahme in window.localStorage im Klartext. Nur der letzte ausdrücklich gesicherte Stand überlebt einen Abbruch. Manuell löschen, auch nach Speichern oder Umbenennen. Maximal 16 Einträge, 131.072 Zeichen pro Text und 524.288 UTF-16-Codeeinheiten für das gesamte JSON. Die Filter erkennen nur einige Geheimnisse. Der Vergleich vor dem Schreiben ist keine fensterübergreifende Transaktion. Bei anderer Revision den Text separat kopieren. Vor Wiederherstellung wird erneut gelesen. Normales Speichern verwendet expectedRevision.

Der finale Build meldet große Chunks (vs 4.118,19 kB, TS-Worker 6.937,56 kB, index 534,54 kB). Der dynamische Import von editor-api.ts in project-search.ts trennt wegen statischer Importe in ask-context.ts und language-service.ts keinen Chunk ab.

## Reproduktion

A. In der jeweiligen Arbeitskopie jeweils einen frischen Node-Prozess starten.

```powershell
node --input-type=module -e "import {ProjectState} from './src/editor-state.ts'; const s=new ProjectState(); s.tabs.paths=Array.from({length:3000},(_,i)=>'dir'+i+'/index.ts');s.selected[0]=s.tabs.paths[0]; const raw=s.snapshot();for(let i=0;i<4;i++){const t=performance.now();const p=ProjectState.restore(raw); console.log(p.tabs.paths.length,performance.now()-t,process.memoryUsage().rss)}"
```

Vorher in ms 12,37 / 12,26 / 12,77 / 10,15. Nachher 58,99 / 2,47 / 2,13 / 1,80. RSS beim ersten Aufruf 64.356.352 / 68.902.912 Bytes. Die Messung umfasst ausschließlich das Parsen und Rekonstruieren des Zustands. Der langsame erste Nachher-Wert ließ sich in F nicht reproduzieren.

B. Nach npm.cmd ci --ignore-scripts --no-audit --no-fund ausführen. Für PERF-004 im Testgenerator nur dirN/index.ts verwenden.

```powershell
node --test "tests/editor*.test.ts" "tests/production-performance.test.ts" "tests/production-recovery.test.ts"
npm.cmd run build
```

C. In src/files.ts syncWatch verfolgen. Bei A → B einen Fehler von unwatch_project simulieren und beim nächsten Wechsel die Abmeldung von A prüfen. watched wird nach dem catch geleert. Der Rückgabewert von listen wird dort ebenfalls nicht aufbewahrt. Wiederholte Initialisierung auf doppelte Ereignisse prüfen. Befund an Agent 39 gemeldet.

D. Momentaufnahme ohne Kommandozeilen oder Prozessinhalte. Fehlende Eltern können auch regulär beendete Starter sein.

```powershell
Get-CimInstance Win32_Process -Filter "Name='codlero.exe' OR Name='node.exe' OR Name='conhost.exe'" | Select-Object Name,ProcessId,ParentProcessId,@{Name='ParentMissing';Expression={-not (Get-Process -Id $_.ParentProcessId -ErrorAction SilentlyContinue)}} | Group-Object Name,ParentMissing | Select-Object Name,Count
```

E. In einer isolierten Testinstanz mit Wegwerfprojekten A und B vor und nach zehn Wechseln D wiederholen. PTY mit bekanntem Kindprozess öffnen, PIDs und Startzeiten festhalten, Terminal und Fenster schließen und Nachkommen vergleichen. terminal.rs:118,134 ignoriert Rückgaben von killer.kill(). Eine erfolgreiche Beendigung des gesamten Prozessbaums ist damit nicht belegt.

WebView-Performanceaufzeichnung vor Neustart mit leerer Sitzung sowie 3.000 Tabs starten. Zeit bis erste Eingabe, read_file-Aufrufe, Long Tasks, Heap nach GC und Worker nach Fensterende vergleichen. Einzelansicht, Split, 1 MiB ASCII und ein Byte mehr prüfen (src-tauri/src/files.rs:51, file_ops.rs:77). In A bearbeiten, über ◇ sichern und nur die isolierte Instanz abrupt beenden. In B darf kein Entwurf von A sichtbar sein. In A einmal unverändert und einmal nach externer Änderung öffnen. Dateiinhalte vor und nach Wiederherstellung vergleichen. Erst explizites Speichern darf schreiben.

F. Node --expose-gc --input-type=module, 24 frische Prozesse in sechs Blöcken alt/neu/neu/alt. Jeweils src/editor-state.ts per git show aus 42aaa96 bzw. e7a5fea lesen, mit node:module stripTypeScriptTypes und absoluter URL für editor-tabs.ts als Data-URL importieren. Datensatz wie A. Nach snapshot GC erzwingen und Ausgangsspeicher erfassen. Vier restore-Aufrufe ohne Konsolenausgabe messen, letzte Instanz bis nach der zweiten GC halten. Alle Ergebnisse enthielten 3.000 Pfade. Erster Aufruf min/Median/max in ms alt 16,83/40,48/473,61, neu 2,83/3,50/11,95. Für Folgewerte je Prozess den Median der letzten drei Aufrufe bilden, dann den Median über alle Prozesse. Die große Streuung unter paralleler Last erlaubt keine eindeutige Ursache für die früheren 58,99 ms. Eine systematische Verlangsamung zeigt diese Reihe nicht.

Median des Zuwachses gegenüber der jeweiligen Ausgangsmessung in Bytes nach vier Aufrufen, jeweils alt → neu

- RSS vor GC 3.473.408 → 3.633.152, nach GC 3.688.448 → 3.897.344.
- heapUsed vor GC 1.529.696 → 1.666.736, nach GC 268.840 → 246.372.

Der höhere Zwischenbedarf passt zu temporären Sets und Arrays. Der zusätzliche RSS bleibt auch nach GC messbar. Die RSS-Spannen vor GC überlappen sich. Absolute Prozesswerte aus A enthalten bereits beim ersten Aufruf rund 4,55 MB Unterschied und isolieren den Algorithmus nicht. Weder ein Leck noch eine dauerhafte Speicherersparnis lässt sich daraus ableiten.

G. `node --test tests/editor-documents.test.ts tests/editor-engine.test.ts tests/editor-tabs.test.ts tests/editor-ui.test.ts tests/production-performance.test.ts tests/production-recovery.test.ts`

PERF-003 misst ausschließlich die Titelberechnung für 3.000 Pfade mit verschiedenen Verzeichnissen, davon 1.500 index.ts und 1.500 individuelle Dateinamen. Zuerst lief Tabs.title für jeden Pfad, danach titles für die gesamte Liste. 651,82 gegenüber 5,90 ms im ursprünglichen Einzellauf, jetzt 223,04 gegenüber 2,97 ms bei identischer Ausgabe. Kein DOM, Datei-I/O oder Monaco-Start. Bei ausschließlich gleichen Basenamen entfällt der Vorteil im alten Messlauf weitgehend (PERF-004).

H. Einmaliger In-Memory-Versuch mit `node --input-type=module`. trim aus editor.ts mit echten visible/releasable und gezähltem release auf zwei wechselnde Projektobjekte anwenden. Je Wechsel einen sauberen Eintrag und einen ausstehenden Lesevorgang entfernen, geänderten Eintrag behalten. In editor-monaco-workers.ts Worker-Importe durch Zähler und window durch EventTarget ersetzen. Pro Wechsel einen Worker zweimal terminieren. Gemeinsamen Worker bei pagehide mit persisted=true behalten und bei endgültigem pagehide einmal beenden. Das prüft die Verwaltung im Editor. Reale Monaco- und WebView-Ressourcen bleiben unter PERF-016 offen.
