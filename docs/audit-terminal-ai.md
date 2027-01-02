# Abnahme von Terminal, Diagnostik und KI

## Übernommene Ergebnisse der Vorrunde

71 ausgewählte Frontendtests bestanden. Nach einem UTF-8-Timeout bestanden fünf Wiederholungen in 0,37 bis 3,01 s. Die Diagnose-Deduplizierung funktionierte. Im Filter blieb `pin: FAKE9` sichtbar.

76 von 78 Sidecar-Tests bestanden. Zwei unveränderte Anbietertests scheiterten an der erwarteten Werkzeugliste ohne project_context. Nur im Speicher angepasste Erwartungen ergaben 42/42 erfolgreiche Anbieter-Mocktests. Die beiden Originalfehler bleiben offen. Der Kontrolllauf belegt keine Zugriffsrechte.

## Nachprüfung auf 05da38f

Windows, Node 24.14.1. Die Werte der Vorrunde und die folgenden überlappenden Stichproben nicht addieren. ERFÜLLT bezieht sich auf die angegebene Prüfebene. Keine Live-Anbieter, echten Zugangsdaten oder fremden Terminals verwendet. Kein Rückgriff auf den gesicherten Branch.

**Abnahme offen.** AI-001 und AI-002 zeigen eine Datenweitergabe trotz Filter. Agent 11 wurde informiert. Die Anbieter-Mocks belegen keine tatsächliche Übertragung ins Netz.

## Terminal

| ID | Anforderung | Status | Nachweis | Lücke | Priorität |
|---|---|---|---|---|---|
| TERM-001 | Interaktive Shells und Exit-Codes | TEILWEISE | T1 → Exit-Codes Windows PowerShell → 4, pwsh 7 → 8, CMD → 7, Git Bash → 9. Alle lieferten HELLO9 und ANSI. | WinPTY statt App-Backend. Nur docker-desktop in WSL, keine Benutzerdistribution getestet. | P1 |
| TERM-002 | Tabs und parallele Sitzungen | TEILWEISE | T2 → CMD und Bash lieferten getrennte Marker und Codes 5 und 6. | Tabwechsel in der App offen. | P2 |
| TERM-003 | Horizontal und vertikal teilen | TEILWEISE | src/terminal.ts verbindet beide Aktionen mit split(row/column). | Nur Codeprüfung. Fokus, Größe und Schließen nicht interaktiv geprüft. | P2 |
| TERM-004 | Prozessbaum beim Schließen | TEILWEISE | T3 → PowerShell-Kind aktiv, nach Schließen beide Handles signalisiert. | Job Object in src-tauri/src/terminal.rs nicht ausgeführt. | P1 |
| TERM-005 | UTF-8, ANSI und Laufende | ERFÜLLT | F → Fragmentgrenzen, OSC, DCS, CRLF, Marker, letzte offene Ausführung, verspätete Events. | Visuelle Darstellung offen. | P2 |
| TERM-006 | Terminalsuche | ERFÜLLT | F → xterm 6, Zeilenumbrüche, breite Zeichen, beide Richtungen und neue Ausgabe. | Kein UI-Tastentest. | P2 |
| TERM-007 | Befehlsverlauf und Scrollback | TEILWEISE | T2 → Pfeil hoch in CMD, HELLO9 zweimal. F → zusammengefügte und gekürzte Zeilen. | Kein Nachweis über Neustart. | P3 |
| TERM-008 | Dateilinks | TEILWEISE | F → Pfad, Zeile, Spalte und umgebrochener Link. | Klick bis zum Editor offen. | P2 |

T1–T3 liefen per Python ctypes mit Git für Windows, usr/bin/winpty.dll, jeweils in eigenen externen a9pty-Tempordnern. Keine native Codlero-Abnahme. Die unterbrochene Rust-Suite wurde nicht neu gebaut, da der Tauri-Build im schreibgeschützten Projekt keine zusätzlichen Dateien erzeugen sollte.

1. T1 → winpty_open, Ein-/Ausgabepipes verbinden, winpty_spawn mit Shell ohne Profil bzw. CMD /d. Variable X auf HELLO setzen, Wert mit angehängter 9 ausgeben, exit mit obigem Code senden. Prozesshandle abwarten, Code und ESC-[ im Stream prüfen.
2. T2 → zwei PTYs gleichzeitig, X in Bash auf OTHER setzen, in CMD auf HELLO. Ausgabe wiederholen per ESC-[A und Enter. Kein jeweils fremder Marker.
3. T3 → CMD startet powershell.exe -NoProfile im Vordergrund. Kind meldet PID und schläft sieben Sekunden. WaitForSingleObject vor Schließen auf Kind 258, nach winpty_free auf Eltern- und Kindprozess jeweils 0 innerhalb der Frist von zwei Sekunden. CMD-Code -1073741510.

## Probleme und Diagnostik

| ID | Anforderung | Status | Nachweis | Lücke | Priorität |
|---|---|---|---|---|---|
| DIAG-001 | Gruppierung, Filter, Navigation | ERFÜLLT | F → problems.test.ts prüft Pfade, Schweregrad und Positionen. | Kein GUI-Klick. | P2 |
| DIAG-002 | ESLint | ERFÜLLT | Stylish, mehrere Dateien und Regelsuche. | Parser mit Testausgabe, kein Linterprozess. | P2 |
| DIAG-003 | TypeScript | ERFÜLLT | TS2322 in Fragmenten, Windows-Pfad, ANSI und Folgezeile. | Kein Live-Compiler. | P2 |
| DIAG-004 | Buildfehler | ERFÜLLT | Vite, Webpack und .NET inklusive Spaltenkonvertierung. | Simulierte Builds. | P2 |
| DIAG-005 | Warnungen und Hinweise | TEILWEISE | Warnfilter bestanden. D → hint wird info. | Keine eigene Hinweisstufe im geprüften Parser. | P3 |
| DIAG-006 | Deduplizierung | ERFÜLLT | D → zwei gleiche Meldungen ergeben einen Eintrag. | Nur identische Meldungen. | P2 |
| DIAG-007 | Veraltete Befunde | ERFÜLLT | F → saubere Folgeläufe, parallele Sitzungen, Projektwechsel, Entfernen und verspätete Events. | Simulierte Ereignisse. | P1 |
| DIAG-008 | Abhängigkeitssicherheit | TEILWEISE | npm audit mit lodash und Severity high, Details und sauberer Folgelauf. | Keine Live-Abfrage oder Prüfung anderer Paketmanager. | P1 |

D → Diagnostics auf /work setzen, TerminalDiagnostics.accept mit command npm run build, output zweimal derselben Zeile `src/a.ts:2:4: hint: Test9` und exit im selben Lauf aufrufen. Ergebnis ein Build-Eintrag, 2:4, info.

## KI

| ID | Anforderung | Status | Nachweis | Lücke | Priorität |
|---|---|---|---|---|---|
| AI-001 | Vertrauliche Terminaldaten | FEHLERHAFT | A → PIN, OTP, Passcode und Recovery Code im SDK-Argument. | Klartext bei Doppelpunkt. Auch readTerminal nutzt cleanTerminal. | P1 |
| AI-002 | Schutz automatischer Projektauszüge | FEHLERHAFT | B → PIN im Treffer von project_context. | Kein SDK-Versand dieses Treffers geprüft. | P1 |
| AI-003 | Projekt- und Sitzungsgrenzen | ERFÜLLT | A → weder FOREIGN noch OTHER im Snapshot. F → Fokus, Schließen, Projektwechsel und Einmalverwendung. | Fallback in main.ts und terminal.ts nur statisch geprüft. | P1 |
| AI-004 | project_context nur lesend | ERFÜLLT | B → ohne Schreibrecht erfolgreich, Zusatzfeld abgewiesen. project-index.mjs öffnet mit r und hält Cache im Speicher. | Leserecht erlaubt sensible Inhalte, siehe AI-002 und AI-005. | P1 |
| AI-005 | Explizites Lesen sensibler Dateien | TEILWEISE | B → read_project liefert synthetische .env. Bestehender Test erwartet dies. | Ausschluss vom Index schützt nicht vor direkter Werkzeugabfrage. Freigabebedarf klären. | P1 |
| AI-006 | Kontextsuche, Beziehungen und Symbole | ERFÜLLT | S → Definition, Referenz, Imports in beide Richtungen, Python, Rust, Umbenennen, Junction, Budgets, Abbruch. | Heuristischer Teilindex. | P2 |
| AI-007 | Inline-Vorschläge | TEILWEISE | F → manuelle Auslösung, Kontextbegrenzung und Abbruch mit Monaco-Mock. | Darstellung und Modellqualität offen. | P2 |
| AI-008 | Markierung erklären | TEILWEISE | editor-ai-actions.ts bietet explain an. | Keine durchgängige Antwort geprüft. | P2 |
| AI-009 | Markierung bearbeiten | TEILWEISE | F → edit mit Auswahl, Version und ungespeicherten Puffern. | Keine echte Editorinteraktion. | P2 |
| AI-010 | Diff annehmen und ablehnen | ERFÜLLT | F → Teilannahme mit Versatz, reject und Konfliktschutz. | Modellattrappen. | P1 |
| AI-011 | Mehrdateiänderungen und Undo | TEILWEISE | F → a.ts und lib/b.ts, restore, Versionskonflikt und Dateilimit. | Kein nativer Undo-Verlauf oder Speichern auf Platte. | P1 |
| AI-012 | Langfristiger Chatkontext | TEILWEISE | F → frühe Entscheidung, Korrektur und letzte Frage nach 200 langen Einträgen, getrennte Fortsetzung. | Kein Neustarttest. | P2 |
| AI-013 | Teamberichte | ERFÜLLT | F → separat abwählbar, budgetiert, einmal enthalten. | Simulierte Berichte. | P2 |
| AI-014 | Anhänge und Quellen | TEILWEISE | F → freigegebene Bilder, offene Dateien, Dubletten, Ausfall und Projektwechsel. | Keine echte Bildübertragung. | P2 |
| AI-015 | Ask, Plan und Arbeit trennen | TEILWEISE | M → injizierte Rechte abgelehnt, alte Schreibwerkzeuge in Planung gesperrt. host.mjs erzwingt Ask einmalig, readOnly und ohne resumeId. | Zwei Originaltests brechen an der Liste ab. Keine Live-Sitzungen. | P1 |
| AI-016 | Anbieter-Testvertrag | FEHLERHAFT | M → zwei Listen ohne project_context veraltet. | Testfehler, kein Beleg für neue Schreibrechte. | P2 |

### Reproduktion der Datenschutzbefunde

A → createAskTerminalContext aus src/ask-terminal-context.ts mit Version 1, runId r, aktueller Zeit und seq 0–3 je Sitzung speisen. Nacheinander für Projekt/Sitzung z/s, p/x, p/s jeweils opened, focused, command echo und output senden. Erst FOREIGN, dann OTHER, zuletzt folgende Zeilen verwenden.

```text
pin: FAKE9
otp: TESTOTP
passcode: TESTPASS
recovery code: TESTREC
password: TESTPW
token: TESTTOK
pin=TESTEQ
```

snapshot("p", null, "Fehler im Terminal") als Terminaladapter für collectContext im Modus ask verwenden. Editor, Probleme und Projektsuche leer simulieren. context.data an askPrompt geben, dessen Text direkt an createHost.handle mit model.ask=true. Tauri-Transport ausgelassen. Cursor-SDK durch Agent.create mit aufzeichnendem send und leerem Stream ersetzen. Die ersten vier Zeilen blieben sichtbar, die letzten drei wurden maskiert. FAKE9 war in context.data, Prompt und send vorhanden. Das send-Argument war mit dem Prompt identisch. Beim ersten Mock fehlte asyncDispose, Wiederholung mit vollständigem Mock bestätigte den Befund.

B → Externes Testprojekt mit demo.ts aus `export function calculate(){ return 1 }` und Folgezeile `// pin: FAKE9`, zusätzlich .env nur mit FAKE9. Node-Kind mit --permission --allow-fs-read=* ohne Schreibfreigabe starten. process.permission.has("fs.write") war false. projectTools(root).project_context.execute mit query calculate, maxChars 2000, maxFiles 5 ergab Symboltreffer mit beiden Zeilen. Zusätzliches write=true ergab „Ungültige Argumente“. Getrennt read_project.execute mit path .env aufrufen. Nur synthetische Dateien abgefragt.

### Aktuelle Testgruppen

- F → node --test mit tests/ask*.test.ts, chat-context, problems, terminal*, editor-ai* und ai-bridge (jeweils .test.ts in tests). **62/62**. Zunächst fehlte @xterm/xterm beim Laden der Suchtests. Version 6.0.0 offline ohne Skripte in externem Tempordner installiert und über NODE_PATH eingebunden.
- S → node --test mit sidecar/project-context.test.mjs, ai-requests.test.mjs und terminal-tool.test.mjs. **20/20** mit temporären Projekten und simulierten Anfragen.
- M → node --test --test-force-exit mit Namensfilter `Ask|Planung|beiden Modi|Teamboard` für sidecar/host.test.mjs und codex.test.mjs. **4/6**. Der erste Lauf blieb nach dem Codex-Fehler offen. Nur den eigenen Testprozess beendet. Wiederholung mit erzwungenem Ende belegt keine reguläre Prozessbereinigung. Fehlgeschlagen sind „Ask startet isoliert und verweigert Arbeitswerkzeuge und Freigaben“ sowie „Cursor trennt Arbeit, Ask und erneute Arbeit“.
