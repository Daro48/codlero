# Produktionssicherheit · 02.01.2027

## Aktueller Stand bf7d656 mit Sicherheitsänderungen aus a34d479

ID | Szenario | Befehl | Status | Ergebnis | Nachweis
---|---|---|---|---|---
SEC-011 | Diff | `git diff HEAD a34d479 -- <sechs Pfade>` | PASS | Keine zwischenzeitlichen Änderungen an diesen Pfaden seit gemeinsamer Basis | 6 Dateien, +119/−14 vor Berichtsergänzung
SEC-012 | SDK-Ergebnisfehler | `git grep -n -F 'result.error?.message' -- sidecar/host.mjs` | FAIL | SEC-010 bleibt offen. Nach run.wait() gelangt SDK-Text direkt in done.message. Nur catch verwendet describeError. | host.mjs:545–559, außerhalb des Schreibbereichs
SEC-013 | UTF-8 | `node --test --test-name-pattern=UTF-8 sidecar/ask-reader.test.mjs` | PASS | 1/1 in 155 ms nach Freigabe für temporäre Dateien (zuvor EPERM bei mkdtemp). SEC-007 hier nicht reproduziert. | Node 24.14.1, ask-reader.test.mjs:31 auf bf7d656
SEC-014 | SDK, Fenster, CSP | `node --test sidecar/production-security.test.mjs tests/production-security.test.ts` | PASS | 3/3, fünf Fehlerklassen inkl. unbekannter Fehler, keine Ausgabe der Testgeheimnisse | errors.mjs und beide Sicherheitstests
SEC-015 | Übernahme | `git hash-object <Pfad>` gegen `git rev-parse a34d479:<Pfad>` | PASS | Alle fünf Code- und Testdateien identisch, Bericht fortgeschrieben | 8c91508, aae7eb0, 15c3207, 4f4d9b5, 718e805
SEC-016 | Sidecar-Regression | `node --test --test-concurrency=2 sidecar/*.test.mjs` | FAIL | Zwei Fehler zur Werkzeugfreigabe in Ask. Alle vier Reader-Tests inkl. UTF-8 bestanden. | codex.test.mjs „Ask startet isoliert…“, host.test.mjs:109 „Cursor trennt Arbeit…“
SEC-017 | Ask-Gegenprobe auf bf7d656 | `node --import <Hook> --test --test-timeout=20000 --test-name-pattern="Ask startet isoliert\|Cursor trennt Arbeit" sidecar/codex.test.mjs sidecar/host.test.mjs` | FAIL | Beide Fehler auch mit ursprünglicher errors.mjs. Codex erhält zusätzlich project_context. Cursor erwartet ebenfalls nur fünf Werkzeuge und meldet ein Fehler- oder Freigabeereignis. Keine Schreibfreigabe nachgewiesen. | registerHooks lädt nur errors.mjs via git show HEAD:sidecar/errors.mjs im Speicher. codex.test.mjs:156, host.test.mjs:99,109
SEC-018 | Git und Schlüsselbund | `cargo test --locked --manifest-path src-tauri/Cargo.toml -j 2 --lib -- remote:: secrets:: --test-threads=2` | PASS | 7/7 in 2,32 s, 73 ausgefiltert | sechs remote::tests und secrets::hides_keyring_details
SEC-019 | Abhängigkeiten | `git diff a34d479 HEAD -- package-lock.json` | PASS | Root-Lockstand unverändert. Kein neuer Audit, SEC-002 bleibt offen. | Monaco 0.58.0 mit eingebettetem DOMPurify 3.4.17, technische Nachweise unten

## Bewertung und verbleibende Risiken

Die Übernahme ist vollständig. Die gezielten Prüfungen bestätigen die Bereinigung geworfener SDK-Fehler, der Push-Fehler und der Schlüsselbundmeldungen. Eine uneingeschränkte Sicherheitsfreigabe bleibt offen.

- SEC-012 hat Priorität. Im Host auch für Ergebnisfehler feste Meldungen verwenden und das done-Ereignis mit synthetischen Zugangsdaten prüfen. Bis dahin können Anfragedaten in der Oberfläche landen.
- SEC-016/017 lassen die vollständige Ask-Isolation unbestätigt. Den vorgesehenen Zugriff auf project_context mit den beiden Werkzeuglisten abgleichen und anschließend die Freigabeprüfungen erneut ausführen.
- SEC-002 bleibt ein Abhängigkeitsrisiko. SAFE_FOR_TEMPLATES ist standardmäßig deaktiviert. Ein npm-Override erreicht die eingebettete Kopie nicht. Bei einem kompatiblen Monaco-Update die enthaltene Datei und den Optionswert erneut prüfen.
- Geheimnisse in bestehenden Git-Pfaden und anderen Git-Diagnosen bleiben möglich. Der echte Windows-Schlüsselbund und die laufende WebView waren nicht Teil dieser Tests. Gesamtprüfung und Produktionsbuild liegen bei Agent 4.

## Historischer Bericht · 01.01.2027

Ausgangspunkt 42aaa96, geprüfter Sicherheitsdiff fe8d0da. Die frühere Prüfung meldete Monaco 0.58.0 mit DOMPurify 3.4.17 und einer eingebetteten Kopie. Ein npm-Override ändert nur die aufgelöste Abhängigkeit und lässt eingebetteten Code unverändert. Der inkompatible npm-Updatevorschlag ist keine geprüfte Behebung. Keine erzwungenen Änderungen oder Ausnahmen. Frühere Sidecar-Audits werden separat nachgeprüft, da im übernommenen Commit keine Protokolle enthalten sind.

ID | Szenario | Befehl | Status | Ergebnis | Nachweis
---|---|---|---|---|---
SEC-001 | Abhängigkeiten | `node -p "require('./package-lock.json').packages['node_modules/monaco-editor'].dependencies.dompurify"` | PASS | Monaco verlangt exakt 3.4.17, auch so aufgelöst | package-lock.json
SEC-002 | Root-Produktion | `npm.cmd audit --omit=dev` | FAIL | 1 hoch, 1 mittel. DOMPurify ≤3.4.18 und abhängiger Editor | [GHSA-qm7q-q8h9-jg8q](https://github.com/advisories/GHSA-qm7q-q8h9-jg8q), [GHSA-hrxw-jjj6-2g2j](https://github.com/advisories/GHSA-hrxw-jjj6-2g2j)
SEC-003 | Sidecar Produktion | `npm.cmd --prefix sidecar audit --omit=dev` | PASS | 0 bekannte Schwachstellen | sidecar/package-lock.json
SEC-004 | Sidecar vollständig | `npm.cmd --prefix sidecar audit` | PASS | 0 bekannte Schwachstellen | gleicher Lockstand
SEC-005 | SDK-Fehler | `node --test sidecar/production-security.test.mjs` | PASS | 5 Kategorien, kein Token oder Prompt, kein fremdes toString | host.mjs:555 und errors.mjs
SEC-006 | Fenster und CSP | `node --test tests/production-security.test.ts` | PASS | 2 Konfigurationstests | src-tauri/capabilities/default.json und tauri.conf.json
SEC-007 | UTF-8 im Ausgangsstand | `node --test --test-name-pattern=UTF-8 sidecar/ask-reader.test.mjs` | FAIL | 1/1 fehlgeschlagen, 11,52 s Testdauer, ERR_SCRIPT_EXECUTION_TIMEOUT | ask-reader.test.mjs:45, ask-reader.mjs:137,273
SEC-008 | KI-Gegenprobe | `node --test sidecar/ask-reader.test.mjs` auf 16b34ed | PASS | 4/4, UTF-8 1,37 s | Hier per node:module registerHooks und git show direkt im Speicher ausgeführt, keine Übernahme
SEC-009 | Eingebettete Kopie | `git grep -n SAFE_FOR_TEMPLATES -- src` und ESM-Quellprüfung | PASS | Kein Aktivieren der Option gefunden | Monaco esm/vs/base/browser
SEC-010 | SDK-Ergebnisfehler | `git grep -n -F 'result.error?.message' -- sidecar/host.mjs` | FAIL | Ungefilterter Text im done-Event möglich | host.mjs:549, Agent 61 informiert

### Reichweite

Der Root-Audit schlägt mit force Monaco 0.53.0 als inkompatibles Downgrade vor. Die zwei Einträge betreffen dieselbe Abhängigkeitskette. Die Hinweise beschreiben das erneute Zusammensetzen von Template-Ausdrücken beim erneuten Parsen nach SAFE_FOR_TEMPLATES. src/editor-monaco-runtime.ts lädt Monaco dynamisch. Eine ausnutzbare Kette in Codlero ist damit allein nicht belegt.

Die lokale Capability gilt für main und project-*, ohne Remote-Freigabe. Die sieben Rechte umfassen auch Zwischenablage lesen und schreiben, Dialog, Opener und Core-Standardrechte. Skripte erben self, Verbindungen sind auf IPC und http://ipc.localhost beschränkt. Inline-Stile und data:-Bilder bleiben zulässig. Die Tests prüfen die Konfiguration, keine laufende WebView oder Berechtigung einzelner Rust-Befehle.

Die UTF-8-Probe unter Node 24.14.1 liest die lange erste Zeile und Abschnittsgrenzen erfolgreich. Erst die Suche nach dem verankerten Literal in Zeile 2 mit regex und ignoreCase überschreitet das 100-ms-Budget eines einzelnen VM-Aufrufs. Die Testdauer umfasst auch die Dateioperationen. Systemlast kann beitragen. Agent 58 hat in 16b34ed für einfache verankerte Literale einen direkten Vergleich per RegExp vorgesehen. Für komplexe Muster bleibt der Timer nötig. Keine Änderung hier.

### Technische Nachweise

Monacos markdownRenderer.js:16 importiert domSanitize.js. Dort ruft Zeile 267 purify_default.sanitize auf. Der relative Import ./dompurify/dompurify.js enthält laut Lizenzkopf Version 3.4.17. Zeilen 1152 und 1292 setzen SAFE_FOR_TEMPLATES standardmäßig auf false. Außerhalb dieser Implementierung fand sich im geprüften ESM-Code und in src kein Einschalten der Option. Die Nutzung des Sanitizers ist im Quellcode belegt, die Ausführung des betroffenen Modus im ausgelieferten Programm nicht. Ein npm-Override kann diese relative Datei nicht ersetzen.

src-tauri/src/lib.rs:194 prüft neue Remotes vor dem Setzen. HTTPS mit Benutzerinfo, Query, Fragment und Backslash werden abgewiesen. Die Übersicht entfernt bei Schema-URLs Benutzerinfo bis zum letzten @ im Hostbereich sowie Query und Fragment. Push-Fehler verwenden feste Texte. Bereits gespeicherte Geheimnisse im Pfad, andere Git-Fehler und bestehende Git-Konfiguration sind dadurch nicht allgemein bereinigt.

Das Windows-native keyring-Backend speichert den Cursor-Schlüssel für codlero/cursor-api-key. Fehlende Einträge ergeben beim Laden None und beim Löschen Erfolg. Sonstige Fehler werden pauschal gemeldet. Die Statusabfrage liefert nur ein Boolean. Ein Test gegen den echten Benutzer-Schlüsselbund erfolgte nicht.
