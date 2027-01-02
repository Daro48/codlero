# Produktionsabnahme · 02.01.2027

**Keine Freigabe.** Gesicherter Zwischenstand aus dem vorherigen Durchlauf gemäß Übergabe.

TypeScript und Produktionsbuild bestanden, 82 Rust-Tests bestanden. Framework-Test mit installierten Typdefinitionen erfolgreich. Browser mit echtem TypeScript-Worker und simuliertem Tauri-Transport. Das Standardskript übersieht drei verschachtelte Testsuiten. Zwei originale Ask-Tests scheitern an project_context, angepasste Kontrollen im Speicher bestehen. Bei 200 % Zoom findet der Test eines von drei Problemsymbolen. npm meldet auch ohne Entwicklungsabhängigkeiten zwei Pakete derselben Monaco-Kette.

Offen sind Mehrdatei-Undo, Filter für base.json, unmaskierte synthetische PIN im Terminalkontext und native Workspace-Abnahme.

## Wiederholung auf 05da38f795f0648b48d79db688b1971eb25c2ff3

Windows, codlero 0.1.0, Node v24.14.1, npm 11.11.0, rustc 1.101.0, Chrome 159.0.8154.113. Ermittelt mit git rev-parse HEAD, node -v, npm -v, rustc -V und VersionInfo.ProductVersion. Vorlaufwerte oben sind übernommene Nachweise.

```powershell
npm ci --ignore-scripts --no-audit --no-fund --no-save
node --test "tests/**/*.test.ts"
npm install --prefix tests/fixtures/frameworks --ignore-scripts --no-package-lock --no-save --no-audit --no-fund
$env:IDE_BROWSER=(Get-Item 'C:\Program Files*\Google\Chrome\Application\chrome.exe').FullName
$env:CODLERO_TEST_CHROME=$env:IDE_BROWSER
node --test "tests/**/*.test.ts"
npm audit --omit=dev --json
npm ls dompurify
npm view monaco-editor version dependencies
npm view dompurify version
```

Der erste Sandboxversuch ohne Pakete und Schreibrecht für temporäre Daten scheiterte mit ERR_MODULE_NOT_FOUND und EPERM. Nach Bereitstellung der Testabhängigkeiten ergaben sich folgende getrennte Originalwerte.

| Lauf | Gesamt | Bestanden | Fehler | Übersprungen |
|---|---:|---:|---:|---:|
| Frontend rekursiv ohne Browser und Framework-Fixture, 6149 ms |269|266|0|3|
| Frontend vollständig, 13129 ms |269|268|1|0|
| Sidecar laut Agent 9 |78|76|2|0|

Die drei Auslassungen betreffen agent-ui, developer-tools-ui und framework. Das separate Standardmuster tests/*.test.ts verfehlt search-navigation/picker.test.ts, search-navigation/workspace.test.ts und workspace/bridge.test.ts. Die zwei Ask-Listen erwarten kein project_context. Nur der Kontrolllauf mit angepasster Erwartung bestand mit 42/42. Keine Addition zum Original.

### Zoom · FEHLERHAFT in der Testannahme

tests/developer-tools-ui.test.ts, Chrome headless 1380×1410, CSS zoom:2, IPC-Mock. Originalassertion icons 1 statt 3. Zwei zusätzliche Läufe über node --input-type=module mit stripTypeScriptTypes, --dump-dom und --screenshot im temporären Profil. PNGs visuell geprüft und mit dem Profil verworfen. Für jede .problem-item wurden focus(), activeElement, getBoundingClientRect() und elementFromPoint im Zentrum geprüft.

* Gleicher Pfad, Text und 21:7 bei drei Schweregraden ergeben eine zusammengefasste Fehlerzeile bei x 900, y 402. Screenshot zeigt einen Fehler und null Warnungen/Hinweise.
* Nur im Speicher line:21 durch line:21+severity.length ersetzt. Screenshot zeigt Hinweis 25:7, Fehler 26:7 und Warnung 28:7 bei y 402, 530,39 und 658,78. Alle Zeilen 349 × 128,39 CSS-Pixel nach Zoom. Fokus und Treffertest jeweils positiv. Beide Läufe ohne gemessenen Überlauf der vier Testcontainer, sechs Tabs, einer aktiv, Status Konflikt. Kein Hinweis auf verdeckte Problemknöpfe in dieser Fixture. Keine Aussage über alle Desktop-Bedienelemente.

### Produktionsabhängigkeiten · P1

npm meldet high für dompurify 3.4.17 und moderate für den direkten Verbraucher monaco-editor 0.58.0. Eine Kette mit zwei Advisories zum erneuten Zusammensetzen von Template-Ausdrücken beim erneuten Parsen unter SAFE_FOR_TEMPLATES.

* [GHSA-qm7q-q8h9-jg8q](https://github.com/advisories/GHSA-qm7q-q8h9-jg8q) moderate, <3.4.18.
* [GHSA-hrxw-jjj6-2g2j](https://github.com/advisories/GHSA-hrxw-jjj6-2g2j) high, <3.5.0.

Ab 3.5.0 sind beide gemeldeten Bereiche verlassen. Registry bietet 3.5.3 an. Auch das aktuelle Monaco 0.58.0 pinnt exakt 3.4.17. Keine auflösbare Korrektur innerhalb dieses Pins. npm schlägt den inkompatiblen Rücksprung auf 0.53.0 vor. Einen gezielten Override auf 3.5.3 separat mit Markdown, Hover, Sanitizing und Build validieren oder korrigiertes Monaco abwarten. Erreichbarkeit im Produkt und Override-Kompatibilität unbewiesen. Keine Updates oder automatische Reparatur.

## Laufzeit und Integrationsgrenzen

`node --test tests/production-performance.test.ts tests/production-recovery.test.ts tests/production-security.test.ts` bestand mit 10/10 in 192,72 ms (Teilmenge). 3000 Tab-Pfade, Titelvergleich 72,87 ms einzeln und 1,74 ms gesammelt. Freigaberegel für saubere Puffer, Split-Listener, Projekttrennung, ungültige Snapshots und Revisionsschutz bestanden. [Workspace-Bericht](audit-workspace.md) nennt für nested_ignore_and_scan_latency im Rust-Debuglauf 1025 erzeugte Dateien, erste Datei 5,8298 ms, 1024 durchsuchte Dateien mit 32768 Treffern in 1589,5554 ms. Kein Rendering oder Millionenprojekt.

Browserkontrolle über `node --input-type=module | node --input-type=module` mit im Speicher instrumentiertem tests/production-e2e/browser.mjs und scripts/ide-browser.mjs. Vite, echtes Monaco, simuliertes IPC. Zum Nachmessen performance.now() und performance.memory.usedJSHeapSize nach has_api_key, unmittelbar vor der Modellzählung und nach fünf B/A-Zyklen protokollieren. Im vorhandenen Worker-Wrapper Konstruktor und terminate zählen. Danach über createModel 524288 Wiederholungen von 15 ASCII-Ziffern plus LF als plaintext anlegen, Zeilenzahl lesen, dispose aufrufen und nach 2000 ms erneut messen. Ein erster Instrumentierungsversuch scheiterte am escaped Zeilenumbruch, Wiederholung mit String.fromCharCode(10) erfolgreich.

| Chrome | Navigation bis Startsignal ms | Wechselblock ms | JS-Heap Bytes Start / vor / nach / Ruhe | 8 MiB Modell ms |
|---|---:|---:|---|---:|
|1600×1000|3261|505,9|81265266 / 86761806 / 91869090 / 104876442|20,2|
|800×600|2537,8|526,8|81334790 / 89287060 / 91182345 / 109055705|20,0|

Beide mit 524289 Zeilen, nach Freigabe je ein Modell. Worker erzeugt/terminate vor Wechsel 3/1, danach 28/25, nach Ruhe 29/27. Syntaxfehler erkannt und wieder entfernt. Kontrolllauf ohne Großmodell bis Start 3323,1 und 2528,6 ms, ebenfalls 28/25 am Ende. Keine erzwungene GC, keine Aussage über Lecks, tatsächliche Worker-Lebensdauer, Prozess-RSS, Datei-I/O oder Editor-Rendering. Browserhauptprozesse nach child.kill mit SIGTERM beendet und exit abgewartet. Reguläres Beenden samt Sidecar/PTY und Kindprozessen offen.

**Native Abnahme NICHT GEPRÜFT.** In dieser Kopie keine gebaute Desktop-EXE. src-tauri/src/lib.rs benutzt app_data_dir und home_dir, Kennung de.codlero.app. Debug umgeht laut Agent 10 die Einzelinstanzprüfung. Separates WebView-Profil gewährleistet keine Datenisolation. Daher kein Start neben laufenden Sitzungen. Für die Abnahme isoliertes Windows-Benutzerkonto oder VM einsetzen. Dort Start bis Bedienbarkeit, RSS, große Dateien, Prozessbaum nach Schließen, Abbruch mit ungespeicherten Änderungen und Neustart prüfen. Windows-Browser und Rust-Teilpfade belegen keine WebView2-, Installer- oder DPI-Kompatibilität.

## Gesamtübersicht und Übergabe

ERFÜLLT bedeutet im benannten Umfang nachgewiesen. TEILWEISE bezeichnet begrenzte Abdeckung, FEHLT eine fehlende Funktion oder Absicherung, FEHLERHAFT eine reproduzierte Abweichung und NICHT GEPRÜFT fehlende Evidenz. P0 bezeichnet kritische Freigabesperren, P1 hohe Risiken vor Auslieferung, P2 wesentliche Nacharbeit, P3 geringe Verbesserungen. Priorität und Status sind unabhängig.

| Bereich | Status | Nachweis und Grenze |
|---|---|---|
| [Editor](audit-editor.md) | FEHLERHAFT | Agent 8 bestätigt Undo und Konfigurationsfilter. Worker-Syntaxprüfung ERFÜLLT im Browser. |
| [Terminal und Diagnostik](audit-terminal-ai.md) | TEILWEISE | Zoom-Kontrolle erfolgreich, Maskierung FEHLERHAFT, App-PTY offen. |
| [Projektverwaltung](audit-workspace.md) | TEILWEISE | Agent 10 bestätigt Windows-Watcher mit externen Prozessen, Git create/switch und resolve mit echten Indexstufen über Adapter. Alias-Importe FEHLERHAFT. Native Merge-UI und vollständige Tauri-Grenze offen. |
| [KI](audit-terminal-ai.md) | FEHLERHAFT | Geheimnisse bis SDK-Mock, zwei rote Werkzeugverträge. Keine Live-Anfrage. |
| Produktionsreife | TEILWEISE | Build laut Vorlauf erfolgreich. Vollständige Aufnahme ins Standardtestscripting FEHLT. Freigabe ausgesetzt. |

### Priorisierte Korrekturen und Abnahmekriterien

1. **P0 Prüfpflicht Datenrettung.** Agent 10 konnte nach Node-Selbstabbruch explizit gespeicherten Entwurf wiederherstellen und abweichende Revision sperren. Automatische Sicherung und Wiederanlauf nach echtem App-Absturz NICHT GEPRÜFT. Vor Freigabe ohne explizites Speichern nachweisen, einschließlich Konfliktfall und Schutz vor Überschreiben. Kein bestätigter P0-Datenverlust.
2. **P1 Geheimnisschutz.** Laut Agent 9 synthetische Terminalereignisse opened/focused/command/output mit pin: FAKE9 und Frage „Fehler im Terminal“ über Snapshot, collectContext, askPrompt und createHost bis Cursor Agent.send im Mock unverändert. Auch otp:, passcode: und recovery code: betroffen. password:, token: und pin= maskiert. Kein fremder Tab oder Projekt im Stichprobentest. demo.ts mit calculate() und PIN-Kommentar liefert über project_context mit query calculate, maxChars 2000, maxFiles 5 die PIN trotz deaktiviertem Schreibzugriff. read_project erlaubt explizites Lesen einer synthetischen .env. Sensible Pfade und Inhalte vor Werkzeugausgabe und Versand absichern, Freigabegrenzen und Negativtests ergänzen. Keine nachgewiesene Übertragung realer Geheimnisse.
3. **P1 Mehrdatei-Konsistenz.** a.ts exportiert foo, b.ts importiert und nutzt foo. F2 auf bar, Undo in A hinterlässt foo/bar, nach Redo und Undo in B bar/foo. Agent 8 reproduzierte dies mit Monaco und simuliertem Transport auch für Entwürfe und Quick-Fix-Batches. Gemeinsame Undo-/Redo-Transaktion mit Konfliktschutz testen.
4. **P1 Projektauflösung.** extends ./base.json mit strictNullChecks false und let x:string=null ergibt mit Basis keine Fehler, ohne Basis TS5083 und TS2322. Rust allowed in language_files.rs blockiert auch strict.rules.json und jsconfig.shared.json, erlaubt tsconfig.base.json. Referenzierte Konfigurationen innerhalb geprüfter Projektgrenzen laden. Nach Ordnerwechsel korrigiert planImports relative Pfade, statische und dynamische @lib/*-Importe bleiben laut Agent 10 unauflösbar. Vor Übernahme über TS resolveModuleName prüfen oder Änderung blockieren.
5. **P1 Lieferkette und Systemtest.** DOMPurify-Befunde wie oben beheben und erneut auditieren. Native Berechtigungs- und Loggingprüfung nachholen. Statisch bestanden CSP und Capability-Liste für main und project-* ohne Remote-Freigabe, einschließlich Zwischenablage lesen/schreiben, Öffnen und Zoom. cli.rs und lib.rs schreiben Fehlerdetails auf stderr. Sichtbarkeit von Pfaden, Geheimnissen und Log-Aufbewahrung zur Laufzeit NICHT GEPRÜFT. Mit synthetischen Markern prüfen.
6. **P2 Testabdeckung.** Rekursives Muster, reproduzierbare Fixture und Browser in CI aktivieren. Deduplizierung getrennt von drei unterschiedlichen Diagnosen prüfen. project_context erst nach Prüfung der Berechtigungen in beide Ask-Vertragstests aufnehmen. Originale erneut vollständig ausführen.
7. **P3 Messqualität.** Wiederholte Kalt- und Warmstarts mit festen Projektgrößen, Speicherverlauf und Prozesszählung archivieren.

**Entscheidung am 02.01.2027 – keine Produktionsfreigabe.** Die bestätigten Offenlegungs- und Konsistenzrisiken reichen für diese Entscheidung aus. Die native Wiederherstellung und Systemintegration bleiben zusätzlich offen. Teamnachweise stammen aus parallelen Arbeitskopien. Keine Gesamtquote.
