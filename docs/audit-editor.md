# Editor-Abnahme · Agent 8

## Herkunft der Nachweise

**V – Vorrunde laut Teambericht.** 44 Tests bestanden. tsc für App, Node und Next fehlerfrei. Chromium mit echtem Monaco und Projektworker, simuliertem Tauri-Dateitransport. 9821 unterschiedliche Suchpfade, 851 geladene Dateien, keine Marker auf page.tsx. Autoimport per Mausklick und Monaco-Rückfall erfolgreich. Sechs erwartete React-Negativdiagnosen verschwanden nach Korrektur. F2 änderte Deklaration und Import, Strg+Z nur die Deklaration.

**S – Aktuelle Quellprüfung.** In src-tauri/src/language_files.rs lehnt allowed bereits vor dem Lesen base.json ab. entry gilt auch für explizite Anfragen. Kein nativer Lauf aus diesem Befund ableitbar.

**T – Aktuell im Speicher.** Node 24, TypeScript 6.0.3 aus dem lokalen Paketcache, transpiliertes createTsProject aus src/ts-project.ts mit framework-support.ts und TS-Standardbibliotheken. Direkte Aufrufe ohne Worker-Transport oder UI. Isolierte virtuelle Dateien unter /p.

**M – Aktuelle Modellprüfung.** Monaco 0.58.0 aus dem Cache, echte TextModel-Instanzen mit gemeinsamem UndoRedoService. Unveränderter Funktionskörper von applyEdits aus src/language-client.ts und validChanges aus language-client-utils.ts. Tokenisierung, Editorumgebung, Snapshot-Umgebung und Dateiabfragen simuliert. Aufruf von undo()/redo() direkt, keine Tastaturautomation. Keine Testdateien auf der Platte.

**N – Nativ.** In dieser Runde kein Rust- oder Tauri-Lauf. Die Rust-Filterauswertung ist Quellprüfung. Das Weglassen einer Datei in T simuliert die Transportfolge. Keine Aussage über tatsächlich gespeicherte Schäden.

## Abnahmeentscheidung

Zwei P1-Fehler stehen einer uneingeschränkten Freigabe entgegen. P0 bezeichnet einen kritischen Blocker, P1 hohe Funktions- oder Konsistenzrisiken, P2 relevante Ergänzungen und P3 nachrangige Absicherung. Der Status gilt für den jeweils benannten Prüfumfang.

## ED-006 und ED-018 · Mehrdateiänderungen

1. a.ts mit `export const foo=1;` und b.ts mit `import {foo} from "./a"; foo;` im selben Projekt öffnen. Analyse abwarten.
2. In a.ts auf foo F2 ausführen und bar bestätigen. In T lieferte rename bei Offset 14 drei Änderungen an den Offsets 13 in A sowie 8 und 25 in B. M übernahm diese als versionierten Batch.
3. In A Strg+Z, dann Wiederholen ausführen. In B dasselbe tun. Erwartet wird jeweils ein gemeinsamer Wechsel aller drei Stellen. V belegt F2 und das erste Undo im Browser. M ergab den vollständigen Verlauf.

| Schritt | Deklaration A | Import und Nutzung B |
|---|---|---|
| Anwenden | bar | bar |
| Undo A | foo | bar |
| Redo A | bar | bar |
| Undo B | bar | foo |
| Redo B | bar | bar |

4. Vor Anwendung in beiden Modellen je ` // draft` anhängen, Diskstand unverändert lassen. M mit denselben Offsets und aktuellen Modellversionen ergab denselben Verlauf. Beide Kommentare blieben erhalten. Negativkontrolle mit nach Snapshot ersetztem B ergab false und unverändertes A.
5. Quick Fix in M über denselben Batch-Einstieg nachstellen. Je eine Einfügung `/*fix*/` bei Offset 0 in A und B mit Entwürfen. Beide Einfügungen gelangen, Undo und Redo wirkten jeweils nur lokal. Dieser Batch war synthetisch. Der echte T-Fall mit `const val = 1; export {};` und Import von val aus A erzeugte TS2459 und einen Export-Fix für nur eine Datei. Ein echter Zweidateien-Fix über das Menü bleibt offen.

**Ursache.** src/intellisense.ts führt die F2-Aktion codlero.intellisense.rename und registerCodeActionProvider über prepare zu client.applyEdits. Der Provider überspringt Fixes mit commands oder neuen Dateien. In src/language-client.ts, applyEdits (ab Zeile 242), prüfen Snapshot, Diskstand und Modellversionen den Ausgangszustand. Die Schleife um pushEditOperations setzt für jedes Modell eigene pushStackElement-Grenzen. Die inversen Operationen dienen nur dem catch-Zweig. Nach Erfolg gibt es keine gemeinsame Undo-Gruppe. Die Prüfung deckt diesen Projektpfad ab, andere Rename-Provider sind separat zu bewerten.

**Folgen und Empfehlung.** Speichern nach einem Teil-Undo kann einen ungültigen Import dauerhaft machen. Bei gleichnamigen Exporten droht eine falsche Bindung. Redo stellt den Gleichstand hier nur wieder her, solange die passende lokale Historie erhalten ist. Eine gemeinsame Transaktion für Rename und Fixes mit Vorwärts- und Rückwärtsänderungen pro URI einführen. Vor jeder Richtung alle beteiligten Versionen und Inhalte prüfen. Bei Konflikt, geschlossenem oder ersetztem Modell vollständig abbrechen und die betroffenen Pfade anzeigen. Zwischenzeitliche Eingaben erhalten. Tests aus beiden aktiven Tabs, mit Entwürfen, nach Speichern, bei Konflikt und mit echtem Mehrdateien-Fix ergänzen.

## ED-004 · Referenzierte Konfigurationen

In tsconfig.json jeweils `{"extends":"./base.json"}` mit dem Namen der Tabellenzeile verwenden. Basisinhalt `{"compilerOptions":{"strictNullChecks":false}}`, a.ts enthält `let x:string=null;`. Jeweils ein frisches virtuelles Projekt mit und ohne Basis initialisieren und diagnostics abfragen.

| Dateiname | Rust allowed laut S | T mit Datei | T ohne Datei |
|---|---|---|---|
| base.json | abgelehnt | sauber | TS5083, TS2322 |
| strict.rules.json | abgelehnt | sauber | TS5083, TS2322 |
| jsconfig.shared.json | abgelehnt | sauber | TS5083, TS2322 |
| tsconfig.base.json | erlaubt | sauber | TS5083, TS2322 |

src-tauri/src/language_files.rs beschränkt JSON auf package.json, jsconfig.json, tsconfig.json und tsconfig.*.json. collect_files nutzt entry auch beim gezielten Nachladen und filtert fehlende Einträge aus. src/ts-project.ts startet mit tsconfig.json und jsconfig.json, folgt Projektverweisen und prüft weitere [jt]sconfig.*.json für nicht zugeordnete offene Dateien. readJsonConfigFile und parseJsonSourceFileConfigFileContent können eine im virtuellen Dateisystem vorhandene Basis unabhängig von dieser Namenssuche lesen. Das bedeutet keine automatische Erkennung beliebiger JSON-Dateien als Projekte.

Fehlende Optionen können Diagnosen, Aliase und Dateiauswahl verändern. Für explizit referenzierte Konfigurationen einen begrenzten, rekursiven Ladepfad mit Zyklenschutz vorsehen. Projektgrenzen, Link-, Größen- und Pfadprüfungen beibehalten. Keine pauschale Aufnahme aller JSON-Dateien. Verweigerte Pfade sichtbar melden. Nativ alle vier Varianten über Scan und Direktabruf sowie Ketten, Zyklen, Links und Ausbruchsversuche testen. Compilerergebnis mit und ohne Transport vergleichen.

## Anforderungsmatrix

| ID | Anforderung | Status | Nachweis | Verbleibende Lücke | Priorität |
|---|---|---|---|---|---|
| ED-001 | TypeScript | ERFÜLLT | V tsc und Worker, T Typprüfung und Rename | Weitere Compilerstände offen | P3 |
| ED-002 | JavaScript und JSDoc | ERFÜLLT | T Zahl per @type, String zugewiesen, TS2322 bei checkJs true, sauber bei false | JS-UI offen | P3 |
| ED-003 | tsconfig und jsconfig | TEILWEISE | T paths und checkJs wirksam, S Compilerparser | Vererbung siehe ED-004, Live-Neuladen offen | P1 |
| ED-004 | Benutzerdefinierte extends-Basen | FEHLERHAFT | S und T Vergleich oben | Native Übertragung und Ketten | P1 |
| ED-005 | Imports und Autoimport | ERFÜLLT | V Klick erfolgreich, T relative und Alias-Imports | Paket-Exports mit Bedingungen offen | P3 |
| ED-006 | F2 mit dateiübergreifendem Undo und Redo | FEHLERHAFT | V und M Verlauf oben | Gemeinsame Historie fehlt | P1 |
| ED-007 | Aliase | ERFÜLLT | T paths @/* auf ./src/*, Import aus @/a ohne Fehler, Definition in src/a.ts | Geerbte Aliase siehe ED-004 | P2 |
| ED-008 | Projektverweise | TEILWEISE | T files leer, references auf ./lib/tsconfig.build.json mit composite, TS2322 in lib/a.ts erkannt | Navigation über Projektgrenzen und Build-Ausgaben offen | P2 |
| ED-009 | React | ERFÜLLT | V sechs erwartete Fehler und Entfernung nach Korrektur | Native Typauflösung offen | P2 |
| ED-010 | JSX | TEILWEISE | T jsx preserve, allowJs und checkJs, box mit String statt Zahl erzeugt TS2322 | TS5055 wegen möglicher Eingabeüberschreibung entfällt mit noEmit, TS2322 bleibt. JSX-UI offen | P2 |
| ED-011 | TSX | ERFÜLLT | T gleiche JSX-IntrinsicElements-Prüfung in x.tsx nur TS2322, V page.tsx sauber | Weitere JSX-Runtimes offen | P3 |
| ED-012 | Frameworkunterstützung | TEILWEISE | S framework-support.ts und ts-project.ts berücksichtigen React, Next und Vite, V Next-Check | Vite-Lauf und Framework-Plugins offen | P2 |
| ED-013 | IntelliSense | TEILWEISE | V Autoimport, T Hover am importierten twice ergibt alias, S completionDetails | Detailanzeige und Abbruch im UI offen | P2 |
| ED-014 | Navigation | ERFÜLLT | T definition auf twice trifft src/a.ts, references liefert Gruppen mit 2 und 1 Treffern | Tabwechsel per UI offen | P3 |
| ED-015 | Projektsymbolsuche | ERFÜLLT | T symbols für twice liefert einen Treffer, S Ctrl+T in intellisense.ts | Picker-Bedienung offen | P3 |
| ED-016 | Signaturhilfe | ERFÜLLT | T signatureHelp in twice(2) liefert eine Signatur, S Provider registriert | Überladungen im Popup offen | P3 |
| ED-017 | Quick Fixes für einzelne Dateien | TEILWEISE | T TS2459 liefert Export-Fix für A | Menüanwendung offen, neue Dateien und Befehle übersprungen | P2 |
| ED-018 | Mehrdateilige Quick Fixes | FEHLERHAFT | S gemeinsamer applyEdits-Pfad, M synthetischer Batch mit lokalem Undo und Redo | Echter UI-Fix über zwei Dateien offen | P1 |
| ED-019 | Projektbezogener Sprachdienst | ERFÜLLT | S ts-analysis.worker.ts verwaltet Projekte per projectId, V echter Worker | Isolation paralleler Projekte offen | P2 |
| ED-020 | Projekteigene TypeScript-Version | FEHLT | S ts-project.ts importiert gebündeltes typescript, language-service.ts deaktiviert externen TS-Server bei Erkennung | Keine Auswahl des Projekt-SDK im geprüften Pfad | P2 |
| ED-021 | Mehrsprachigkeit der Sprachdienste | TEILWEISE | S language-service.ts und lsp_process.rs mit Pyright und rust-analyzer neben TS/JS | Native Sitzungen und Sprachwechsel offen | P2 |
| ED-022 | Diagnosen bleiben aktiv | ERFÜLLT | V React-Negativtest, T TS2322 und TS5083, S siehe unten | Zeitfenster beim Providerwechsel offen | P1 |
| ED-023 | Ressourcenfreigabe | TEILWEISE | S language-client.dispose beendet Worker, Timer, Anfragen, Listener und leert Maps, ts-project.dispose leert Modelleinträge | Keine Heap-Messung nach wiederholtem Projektwechsel | P2 |
| ED-024 | Große Projekte | TEILWEISE | V 9821 Pfade und 851 Dateien, S Limits unten | Grenzlast, Latenz und Speicher nativ offen | P2 |
| ED-025 | Monaco-Rückfall | ERFÜLLT | V Rückfall erfolgreich, S dispose und fallback | Wiederanlauf nach mehreren Ausfällen offen | P3 |
| ED-026 | Nativer Editor-Dateitransport | NICHT GEPRÜFT | S Rust-Code gelesen, V und M simuliert | Echter Tauri-Durchlauf einschließlich ED-004 | P1 |

## Diagnosen und Grenzen

**Keine pauschale Abschaltung im geprüften TS/JS-Pfad.** src/ts-project.ts sammelt Konfigurations-, Options-, globale, syntaktische und semantische Diagnosen. language-client.ts render entfernt für erfasste offene Quellmodelle gezielt die Monaco-Marker der Eigentümer typescript und javascript und verwendet codlero-project-ts für die Projektdiagnosen. Das kann die sichtbaren Marker beim Wechsel verändern. language-service.ts übernimmt bestehende Diagnoseoptionen. editor-monaco-runtime.ts setzt bei JSON enableSchemaRequest auf false, was externe Schemaanfragen betrifft. Die checkJs-Gegenprobe belegt die Wirkung projektspezifischer Optionen.

**Lastgrenzen laut Code.** language-client-utils.ts begrenzt auf 24000 Suchpfade und 6000 Typabhängigkeiten. language-client.ts prüft bis zu 24 Nachladerunden und summiert text.length bis 96 × 1024² UTF-16-Codeeinheiten. Rust begrenzt unter anderem auf 4 MiB pro Datei, 20000 Scan-Dateien und 12 Pfade je Direktabruf. V blieb unter den Such- und Dateigrenzen. Daraus folgt keine Leistungszusage für Grenzlast.

