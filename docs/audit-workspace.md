# Abnahme von Workspace, Suche und Git

2. Januar 2027 · Windows · Arbeitskopie a10 · HEAD 2bd9d7a · Node 24.14.1 · Cargo 1.101.0

**Teilabnahme.** 53 Node- und 23 Rust-Tests bestanden. Keine bestätigten P0- oder P1-Fehler in den geprüften Abläufen. Eine vollständige Desktop-Freigabe bleibt offen. Vor Beginn zeigte `git --no-optional-locks status --short` keine Änderungen. Nach Entfernen der Testkopie war der Status ebenfalls leer. Andere Arbeitskopien sind nicht Gegenstand dieser Aussage.

## Reproduktion und Ergebnisse

Im leeren temporären Unterordner .audit10-temp Kopien von src, tests, src-tauri, index.html, tsconfig.json und beiden npm-Manifesten verwenden. TEMP und TMP auf diesen Unterordner setzen. Ausschließlich lokale Abhängigkeiten und lokale Historie verwenden. Der erste Node-Versuch im schreibgeschützten Ausgangsstand ergab 37 erfolgreiche und drei blockierte Tests wegen fehlender Pakete und verweigertem mkdtemp. Die folgenden Ergebnisse stammen aus der isolierten Kopie.

```powershell
npm ci --offline --ignore-scripts --no-audit --no-fund
node --test --test-reporter=spec tests/files*.test.ts tests/explorer*.test.ts tests/workspace/*.test.ts tests/search-navigation/*.test.ts tests/project-search.test.ts tests/git-panel.test.ts tests/editor-documents.test.ts
node --test tests/editor-tabs.test.ts tests/editor-ui.test.ts
cargo test --offline --locked --manifest-path src-tauri/Cargo.toml --lib project_search:: -- --nocapture
$bin=(Get-ChildItem src-tauri/target -Recurse -Filter 'codlero_lib*.exe' | Select-Object -First 1).FullName; & $bin 'files::tests::' 'file_ops::tests::' 'git::control::tests::' --skip erstellen_verschieben_papierkorb
git clone --quiet --no-hardlinks --single-branch .. history
git -C history remote remove origin
Push-Location history
node tests/git/native.mjs
Pop-Location
npm install --offline --ignore-scripts --no-save --no-audit --no-fund playwright-core@1.61.1
$env:PATH="$PWD/node_modules/.bin;"+$env:PATH
$env:WORKSPACE_REF='HEAD'
node tests/search-navigation/ide.mjs
```

- Node 49/49 in 501,713 ms und 4/4 in 1016,789 ms. Rust 11/11 in 2,78 s und 12/12 in 30,93 s, darunter zwei language_files-Tests durch den Teilstringfilter. Der erste Zugriff auf das Testprogramm unter debug/deps fand nichts. Der rekursive Filter fand die erzeugte EXE unter debug/build. Papierkorbtest wegen systemweitem Ziel ausgelassen. Git-Rundentests mit Commit-Erzeugung ausgeschlossen.
- Rust-Debuglauf in src-tauri/src/project_search.rs, nested_ignore_and_scan_latency. 1025 Dateien mit je 32 Unicode-Zeilen und CRLF anlegen, keep0 über verschachtelte Ignore-Regeln ausschließen. Erste Datei nach 5,8298 ms, 1024 Dateien und 32768 Treffer nach 1589,5554 ms. Separater parallel_roots_cancel_and_limit mit Abbruch einer Wurzel und 5000 Treffern in 286,7778 ms. Einzelmessungen ohne Rendering, keine Aussage über dauerhaft garantierte Latenzen.
- tests/git/native.mjs meldete „Rust Git and frontend payloads OK“ und „Workspace contracts OK“. In lokaler Kopie mit Historie README zweimal ändern, alten Token ablehnen, Index vergleichen, neu bestätigen, stagen und zurücknehmen. Echter Git-Prozess und Rust execute, TS-Payload über Testadapter. Tauri-AppHandle und Sperre ersetzt. Registrierung in src-tauri/src/lib.rs geprüft. Kein Commit, Push oder Remote-Zugriff.

## Browser mit simuliertem Backend

Edge über Playwright und lokalen Vite-Server. Die Browserläufe zählen separat. Die Rust-Tests belegen keine durchgängige Desktop-IPC-Verbindung.

- tests/search-navigation/ide.mjs zweimal Timeout bei page.goto nach 9 s. Über node:module registerHooks nur im Arbeitsspeicher 9000 durch 60000 ersetzt. Dann bestanden trotz Vite-Sourcemap-Meldungen. Strg+Umschalt+F, Strg+P, same.ts in alpha und beta öffnen, wechselnden Monaco-Inhalt und Breadcrumb prüfen, zurück und vor per Schaltfläche, Symbolübersicht öffnen, Suche abbrechen, Vorschau für zwei Treffer bestätigen. Unbekannter Editorstatus und externe Revision verhindern Schreiben, bei sauberem alpha bleibt dirty beta ausgeschlossen.
- tests/workspace/explorer.html und tests/git/desk.html über Vite createServer mit configFile false, optimizeDeps.noDiscovery true und include für @tauri-apps/api/mocks, typescript und monaco-editor auf 127.0.0.1 öffnen. Git-Fixture per transformIndexHtml vor der Vite-Verarbeitung ab dem letzten await confirm() bis unmittelbar vor document.title kürzen. Die Commit-Bestätigung entfällt. Der Push-Button der Fixture verwendet ausschließlich einen lokalen Callback ohne Git-Zugriff.
- Erster Abfangversuch nach HTML-Transformation fand die Schnittstelle nicht. Ohne vorgebündeltes TypeScript scheiterte die Explorer-Vorschau an createSourceFile, ein weiterer Aufruf überschritt 30 s. Mit obiger Vorbündelung und 90 s Navigationslimit ergaben Git-Titel und Explorer-output jeweils PASS. Git prüfte Split-Diff, Indexvorschau, Branch- und Konfliktdialoge, Dirty-Sperre und Blame-Ziel. Explorer prüfte zwei Watch-Anmeldungen, Wiederaufbau, erzeugte und entfernte Dateien, Drag-and-drop, Importvorschau, Kollision und externe Revision. Das Ziel kann bereits verschoben sein, wenn die Importänderung wegen einer fremden Revision ausbleibt. Dann Verweise nachprüfen.

## Nachprüfung am 2. Januar 2027 · HEAD 05da38f

Die Zahlen oben gehören zum ersten Lauf. Die folgenden Einzelprüfungen liefen separat in einem eigenen Windows-Tempverzeichnis mit TEMP und TMP dort, npm ci wie oben. Für Git lokal `git clone --no-hardlinks --single-branch --quiet -- <Arbeitskopie> history` und `git -C history remote remove origin`. Keine neuen Commits oder Netzwerkzugriffe.

- **WS-002 bis WS-004.** In history mit `node --input-type=module` über registerHooks den Aufbau von tests/git/native.mjs bis einschließlich call verwenden. Im temporären Cargo-Projekt notify 8.2 und ein zweites Binärziel ergänzen. Dafür file_watch.rs bis vor pub(crate) fn changed ohne die Imports crate::files und tauri übernehmen. Mit `cargo build --offline --target-dir <temp>/target` beide Ziele bauen. Watches::start auf ein temporäres Verzeichnis mit src setzen. Je einen externen Node-Prozess für writeFileSync, appendFileSync, renameSync und unlinkSync starten. Nach jedem Schritt über mpsc mit 5 s Empfangslimit auf das passende Ereignis warten. Beobachtet wurden created und modified für src/a, moved für src/b mit old_path src/a und deleted für src/b sowie zusätzliche modified für src. Ein Durchlauf bis zum Rust-Callback.
- **GIT-006 und GIT-009.** Im inneren Klon ohne Remotes `git branch prior HEAD~1` ausführen. Über control.ts und Rust execute jede Aktion zuerst zur Vorschau, dann mit deren Token als confirmed aufrufen. create back, switch prior und switch back bestanden. Branchname und HEAD geprüft, zuerst 05b5288, danach 05da38f. Für f.txt mit `git hash-object -w --stdin` base, ours und theirs erzeugen und mit `git update-index --index-info` als Stufen 1 bis 3 im Modus 100644 eintragen. Arbeitsdatei auf unresolved setzen. resolve mit Text resolved bestätigte die Auflösung. `git ls-files -u` zuvor drei Zeilen, danach leer. `git show :f.txt` und Arbeitsdatei enthielten resolved. Konflikt gezielt im Index aufgebaut. AppHandle, Sperre und Bedienung des nativen Editors bleiben offen.
- **WS-008.** Unter `node --input-type=module` planImports mit virtueller Dateiliste und Revision 1 aufrufen. src/lib/deep nach src/new/a/b verschieben. In src/app.ts wurde der Reexport ./lib/deep/x zu ./new/a/b/x, in der verschobenen x.ts der Reexport ../../common zu ../../../common. Statischer und dynamischer Import von @lib/deep/x blieben unverändert. TypeScript resolveModuleName mit Bundler, baseUrl / und paths @lib/* → src/lib/* lieferte vor dem Verschieben /src/lib/deep/x.ts, danach undefined. Risiko für Builds mit Aliasen. Vor Freigabe Aliasverweise separat prüfen. Geprüft wurde der Änderungsplan.
- **WS-015.** Zwei Prozesse mit `node --experimental-webstorage --localstorage-file=isolated.sqlite --input-type=module` im selben Testordner. Ohne experimentellen Schalter fehlte localStorage. DocumentBuffer für a.ts mit base und Revision 1 auf „Entwurf ä“ ändern, recovery(localStorage).update explizit ausführen, dann nur den eigenen Node-Prozess per process.kill(process.pid,'SIGKILL') beenden (Exit 1). Im zweiten Prozess list und restoreDraft auf frischem Puffer prüfen. Text exakt wiederhergestellt, dirty wahr, Revision 2 abgelehnt (Exit 0). Automatische Sicherung vor update ist damit nicht belegt.

**Desktop weiterhin offen.** cli.rs überspringt die Einzelinstanzprüfung im Debugmodus. lib.rs verwendet app_data_dir und home_dir. Eine sichere Trennung aller Nutzerdaten war nicht nachgewiesen. Keine Desktopinstanz gestartet oder beendet. In einem getrennten Benutzerprofil sind Tauri-Ereignisse bis Explorer und Editor, vollständiger Neustart mit Projekt und Ansichten, Abbruch mit ungesichertem Text sowie die Konfliktbedienung noch zu prüfen. P0 bei WS-015 bezeichnet die Priorität der offenen Abnahme. Ein Datenverlust wurde nicht beobachtet.

## Anforderungsmatrix

P0 bezeichnet Schutz vor Datenverlust oder Sicherheitsrisiken, P1 Kernfunktion, P2 Einschränkung, P3 Detail. Die Priorität bewertet die Anforderung, auch wenn sie bestanden ist. ERFÜLLT gilt im angegebenen Testumfang. TEILWEISE kennzeichnet begrenzte Abdeckung oder Funktion. FEHLT, FEHLERHAFT und NICHT GEPRÜFT sind für nachgewiesene Abwesenheit, reproduzierte Produktfehler und vollständig ungeprüfte Anforderungen vorgesehen. Pfade relativ zu src für TypeScript, src-tauri/src für Rust und tests für Tests. bridge.test.ts und explorer.html liegen unter tests/workspace, picker.test.ts, workspace.test.ts und ide.mjs unter tests/search-navigation, native.mjs und desk.html unter tests/git.

### Workspace und Explorer

| ID | Anforderung | Status | Nachweis mit tatsächlicher Datei und Funktion oder Test | verbleibende Lücke | Priorität |
|---|---|---|---|---|---|
| WS-001 | Projektgrenzen und Pfade | ERFÜLLT | files.rs verlaesst_den_projektordner_nicht, bridge.test.ts restore | Keine laufenden Linkwechsel getestet | P0 |
| WS-002 | Externe Änderungen | TEILWEISE | file_watch.rs native, editor-documents.test.ts externe Änderung | Windows-Watcher modified bestätigt, Dauerlauf und IPC offen | P1 |
| WS-003 | Neue Dateien und Löschungen | TEILWEISE | file_watch.rs native, native.mjs api.files und explorer.html | Windows created/deleted bestätigt, IPC und Papierkorb offen | P1 |
| WS-004 | Externe Umbenennung | TEILWEISE | workspace/bridge.ts bridge, native.mjs moved | Windows moved mit altem Pfad bestätigt, Desktop offen | P1 |
| WS-005 | Drag-and-drop Datei | TEILWEISE | files.ts side.ondrop, explorer.html drag | Backend simuliert | P1 |
| WS-006 | Ordner verschieben und umbenennen | TEILWEISE | files.ts run, file_ops.rs relocate | Kein erfolgreicher nativer Ordnerdurchlauf | P1 |
| WS-007 | Dateien umbenennen | TEILWEISE | files.ts run und move_entry in file_ops.rs | Kein nativer F2-Durchlauf | P1 |
| WS-008 | Importpfade aktualisieren | TEILWEISE | workspace/imports.ts planImports und resolve, bridge.test.ts Unicode-Projekt | Verschachtelte relative Pfade korrekt, @lib/* nach Verschieben unauflösbar | P1 |
| WS-009 | Ungespeicherte Dokumente und Schreibkonflikt | ERFÜLLT | editor-documents.test.ts, file_ops.rs nur_ein_speichervorgang_gewinnt | Keine Prozessabstürze simuliert | P0 |
| WS-010 | Multi-Root | TEILWEISE | ide.mjs active, workspace/workspace.ts activate und roots, project_search.rs parallel_roots_cancel_and_limit | Gemeinsame Wurzeln, Explorer zeigt eine aktive Wurzel | P2 |
| WS-011 | Projektwechsel und Wiederöffnung | TEILWEISE | files.rs gespeichertes_projekt_nach_neustart, editor-tabs.test.ts Projektwechsel | Kein kompletter App-Neustart | P1 |
| WS-012 | Tabs und aktive Datei | ERFÜLLT | editor-state.ts ProjectState.snapshot und restore, editor-tabs.test.ts | Zustandsmodell geprüft | P2 |
| WS-013 | Cursor und Scrollposition | TEILWEISE | editor-state.ts positions, workspace.test.ts Cursor updates | Keine visuelle Kontrolle nach Neustart | P2 |
| WS-014 | Split und aktive Ansicht | TEILWEISE | editor-state.ts direction, ratio und active, editor.ts split | Kein Fensterneustart | P2 |
| WS-015 | Entwürfe | TEILWEISE | editor.ts manageDrafts und restoreDraft, editor-documents.test.ts | Node-Abbruch nach recovery.update bestanden, Desktop und ungesicherte Änderungen offen | P0 |
| WS-016 | Nur Monaco ohne zweite Vorschau | TEILWEISE | files.ts openFile sendet codlero:open-file, preview dient Importdialog | Kein visueller Desktop-Durchlauf | P2 |

### Suche und Navigation

| ID | Anforderung | Status | Nachweis mit tatsächlicher Datei und Funktion oder Test | verbleibende Lücke | Priorität |
|---|---|---|---|---|---|
| SEARCH-001 | Volltext und große Daten | ERFÜLLT | project_search.rs nested_ignore_and_scan_latency | Ein lokaler Messlauf | P2 |
| SEARCH-002 | Regex und ungültige Muster | ERFÜLLT | project_search.rs invalid_regex_and_cancel und evaluate | Nullbreite Treffer übersprungen | P2 |
| SEARCH-003 | Groß-/Kleinschreibung und ganze Wörter | ERFÜLLT | project_search.rs words_limits_and_cancellation | Kombinierter Test | P2 |
| SEARCH-004 | Include und Exclude | ERFÜLLT | project_search.rs filters_and_boundaries | Keine UI-Eingabe geprüft | P2 |
| SEARCH-005 | Verschachtelte .gitignore | ERFÜLLT | project_search.rs nested_ignore_and_scan_latency | Lokales Fixture | P2 |
| SEARCH-006 | Abbruch paralleler Suchen | ERFÜLLT | project_search.rs parallel_roots_cancel_and_limit | Keine Desktop-Lastmessung | P1 |
| SEARCH-007 | Gruppierte Ergebnisse | TEILWEISE | project-search.ts render, tests/project-search.test.ts | Keine visuelle Kontrolle vieler Gruppen | P2 |
| SEARCH-008 | Positionen und Unicode | TEILWEISE | project_search.rs utf16_regex_groups_and_crlf, navigation/picker.ts go | Kein Klicktest mit Emoji im Zieltext | P1 |
| SEARCH-009 | Einzelersetzung | TEILWEISE | project_search.rs evaluate mit ausgewählter ID | Einzelbestätigung im Browser offen | P1 |
| SEARCH-010 | Mehrfachersetzung mit Vorschau und Bestätigung | TEILWEISE | project_search.rs preview_save_and_revision_conflict_with_bom, ide.mjs data-confirm | Keine native Mehrdatei-Transaktion nachgewiesen | P0 |
| SEARCH-011 | Revision und ungespeicherte Inhalte | ERFÜLLT | project_search.rs reject_unknown_ranges_and_conflicting_revisions, workspace.test.ts Missing, dirty and ambiguous replies | Suche auf Platte, keine Volltextgarantie für Entwürfe | P0 |
| SEARCH-012 | BOM und CRLF | ERFÜLLT | project_search.rs preview_save_and_revision_conflict_with_bom | UTF-8-Test | P1 |
| SEARCH-013 | Quick Open | ERFÜLLT | navigation/picker.ts go, workspace.test.ts Fuzzy matching, ide.mjs | Desktop offen | P2 |
| SEARCH-014 | Breadcrumbs | TEILWEISE | navigation/picker.ts update und go | Ordneraktion in picker.test.ts simuliert | P2 |
| SEARCH-015 | Symbolübersicht | TEILWEISE | navigation/picker.ts symbols.onclick | Sprung aus Liste offen | P2 |
| SEARCH-016 | Vor und zurück | ERFÜLLT | ide.mjs active, navigation/history.ts, workspace.test.ts Cursor updates | Desktop offen | P2 |
| SEARCH-017 | Kürzel | TEILWEISE | ide-keys.ts bindIdeKeys, navigation/picker.ts keydown | Strg+Umschalt+H und Alt+Pfeile nur statisch | P2 |

### Git

| ID | Anforderung | Status | Nachweis mit tatsächlicher Datei und Funktion oder Test | verbleibende Lücke | Priorität |
|---|---|---|---|---|---|
| GIT-001 | Status und Änderungen | ERFÜLLT | native.mjs status, control.rs entries und nul_records | Tauri-Grenze offen | P1 |
| GIT-002 | Visuelles Diff | TEILWEISE | native.mjs work und index, desk.html index preview | Native Darstellung offen | P2 |
| GIT-003 | Staging | ERFÜLLT | native.mjs confirm(stage), control.rs isolated_index | Lokal | P1 |
| GIT-004 | Unstaging | ERFÜLLT | native.mjs originalIndex und Dateitext | Lokal | P1 |
| GIT-005 | Commit-Oberfläche | TEILWEISE | control.rs isolated_index, desk.html Indexvorschau | Keine Ausführung beabsichtigt | P1 |
| GIT-006 | Branches | ERFÜLLT | native.mjs branches, control.rs execute | create und switch hin und zurück bestanden, Desktop offen | P1 |
| GIT-007 | Historie | ERFÜLLT | native.mjs history(0) und history(1) | Lokale Historie | P2 |
| GIT-008 | Blame | ERFÜLLT | native.mjs authors und README-Zeilen | Lokale Historie | P2 |
| GIT-009 | Merge-Konflikteditor | TEILWEISE | control.rs conflict_stages_and_stale_result, desk.html resolve, Rust resolve mit Indexprüfung | Keine echte Desktop-Bedienung | P1 |
| GIT-010 | Schutz vor veralteter Bestätigung | ERFÜLLT | native.mjs stale, control.rs conflict_stages_and_stale_result | Kein konkurrierender Fremdprozess | P0 |
| GIT-011 | Frontend bis Rust | TEILWEISE | git/control.ts control, lib.rs git_control, native.mjs execute | AppHandle und Sperre ersetzt | P1 |
