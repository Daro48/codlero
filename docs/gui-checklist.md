# GUI-Prüfung für Codlero

## Vor dem Lauf

Im Projektstamm mit installierten Lockfile-Abhängigkeiten, Node 24 und lokalem Edge oder Chromium arbeiten. Bei abweichendem Installationspfad in PowerShell `$env:IDE_BROWSER = 'C:\Pfad\chrome.exe'` setzen. Kein geöffnetes Codlero, kein angemeldetes Profil und kein Tauri-Prozess erforderlich.

```powershell
git rev-parse --short HEAD
node --test "tests/*.test.ts"
node node_modules/typescript/bin/tsc --noEmit
node node_modules/vite/bin/vite.js build --configLoader native --outDir (Join-Path $env:TEMP ('codlero-build-'+[guid]::NewGuid()))
node scripts/gui-audit.mjs
node scripts/gui-audit.mjs --full
node scripts/gui-audit.mjs --full --reduced
node scripts/gui-audit.mjs --size=1600x900 --theme=light --zoom=200 --scenario=parallel
node scripts/gui-audit.mjs --size=640x400,800x600 --theme=dark --zoom=125,150 --scenario=settings,keyboard --reduced
```

Der Standardlauf entspricht `--quick` mit 1366×768 und 640×400, beiden Themes, 100 % und chat, settings, keyboard, reopen. Jeder Filter ersetzt die jeweilige Dimension. Kommas ohne Leerzeichen verwenden. Für alle Szenarien einer Größe `--full --size=800x600` angeben. Der vollständige Lauf braucht Platz für 1.064 PNGs pro Bewegungsmodus.

Der Audit baut mit Vite in einem separaten temporären Ordner, verwendet eine lokale Vorschau auf 127.0.0.1 und startet einen eigenen Headless-Browser. Die Seite erhält isolierte Tauri-Mocks, Projektdaten im Speicher und synthetische Ereignisse. Externe Verbindungen der Seite sind per CSP eingeschränkt. Keine echten Konten, Chats oder Projektdateien laden. Das Profil und der Audit-Build werden beim Beenden entfernt. Der zuerst ausgegebene Ordner enthält die aufzubewahrenden PNGs und `results.json`. Bei Abbruch mit Strg+C das Aufräumen abwarten.

## Matrix

| Dimension | Werte |
|---|---|
| Ausgangsfenster in CSS-Pixeln | 1920×1080, 1600×900, 1366×768, 1280×720, 1024×768, 800×600, 640×400 |
| Theme | light, dark |
| Zoom in Prozent | 100, 125, 150, 200 |

Alle 56 Kombinationen mit jeder der folgenden 19 Szenarien prüfen. Der Browser erhält gerundete Layoutmaße von Fenstergröße × 100 / Zoom bei festem DPR 1. `viewport` ist die Ausgangsgröße, `actual` enthält gemessene Innenmaße, Theme, DPR und Breitenverhältnis. Bei 640×400 und 200 % entstehen 320×200. Diese Simulation prüft Umbruch und Platzbedarf. Die Zoomanzeige der App bleibt bei 100 %. Nativen WebView-Zoom, Schrift-Rasterung und Betriebssystemskalierung separat überprüfen.

| Szenario | Sichtprüfung und erwartetes Verhalten |
|---|---|
| chat | Editor ausgeblendet, Verlauf und Eingabe sichtbar |
| editor | Datei in Monaco, Chat ausgeblendet, Tabs und Status erreichbar |
| split | Demo-Datei und Chat sichtbar, bei schmalen Breiten zulässigen Umbruch prüfen |
| explorer | Projektbaum öffnen, Dateiauswahl und Splitter prüfen |
| parallel | Zweiten Chat öffnen, beide Eingaben per Tastatur erreichen, keine verdeckten Aktionen |
| terminal | xterm sichtbar, Eingabe und Größenänderung prüfen |
| problems | Vom Terminal zu Problemen wechseln, korrektes Panel und Rückwechsel prüfen |
| filename | Langer Name endet auf Ende.ts, vollständiger Name über Tooltip oder zugängliche Beschriftung |
| message | Lange Nachricht und Codezeile, Kopieren und internes Scrollen prüfen |
| running | Laufender Agent und Stopp erreichbar, Status auch ohne Farbe eindeutig |
| approval | Schreibanfrage mit Diff, alte und neue Zeile, Ablehnen und Erlauben erreichbar |
| settings | Schlüsselsymbol, Projektname und bestehende Konten-IDs prüfen |
| accounts | Cursor, Codex und Projekt getrennt, Anmeldestatus entspricht simuliertem Zustand |
| empty | Explorer ohne Einträge, hilfreicher Leerzustand |
| error | Synthetischer Sendefehler verständlich, Eingabe wieder verwendbar |
| keyboard | Kontoschalter fokussieren, Enter, Tab, Umschalt+Tab, Escape, Fokus zurück |
| reopen | Editor einklappen und wieder öffnen, Ausgangsbreite ±2px und Monaco-Layout prüfen |
| dialog | Über Kontoschalter geöffneten Dialog und ui-dialog prüfen |
| notification | Simuliertes codexLogout-Ereignis, Erfolgsmeldung ohne reale Anmeldung |

## Auswertung und Wiederholung nach dem Merge

1. Merge-Stand und Browser-Version festhalten. Node-Tests, TypeScript, Produktionsbuild und Schnelllauf erneut ausführen. Erst danach beide vollständigen Läufe auswerten. Fehlende Test-IDs mit dem Team abgleichen, keine Ersatzoberflächen erzeugen.
2. JSON aus dem ausgegebenen Verzeichnis lesen. `not-run` ist ausstehend, `blocked` bedeutet fehlende Messgrundlage, `failed` eine verletzte automatische Erwartung. `passed` kann offene Sichtprüfungen enthalten. Ein Fehler oder blockierter Fall setzt den Exitcode ungleich null.
3. Pro Fall Screenshot und Befunde zusammen prüfen. Bei keyboard zeigt das Bild den Zustand nach Escape. `severity=review` ist ein Hinweis. Mittelpunkte können außerhalb eines legitimen Scrollbereichs liegen. Per Tab und Scrollen nachprüfen. Monaco, Terminal, Diffs und Code dürfen intern scrollen. Ellipsen nur akzeptieren, wenn der volle Inhalt verfügbar ist.
4. Normale Textkontraste ≥4,5:1 prüfen. Transparenzen, Verläufe, Hover, deaktivierte Zustände, Fokus und sichtbare Umrisse manuell ansehen. Tokens mit der Designreferenz vergleichen. Abstände im 4px-Raster, Schriften 11/12/13/14/16px, Radien 4/6/10px, Controls 30px, Toolbar 38px, einheitliche SVGs und etwa 140ms Übergänge prüfen. Bei reduzierter Bewegung auch dynamische Übergänge beobachten.
5. Native Dialoge, kritische Bestätigungen, reale Zoomstufen, Splitterziehen, Wiederöffnen und Tastaturreihenfolge in einer isolierten Testinstallation mit synthetischen Daten prüfen. Keine echten Anmeldungen oder Freigaben durchführen.
6. Abweichungen mit Stand, Komponente, Fenster, Theme, Zoom, Schritten, Erwartung und Bild an den zuständigen Chat melden. Nach Korrektur denselben Filter und angrenzende Größen wiederholen. Keine Gesamtfreigabe bei offenen Pflichtprüfungen.

```powershell
$ordner = Read-Host 'Temporärer Audit-Ordner'
$faelle = Get-Content -Raw (Join-Path $ordner results.json) | ConvertFrom-Json
$faelle | Group-Object status | Select-Object Name,Count
$faelle | Where-Object status -ne passed | Select-Object viewport,theme,zoom,scenario,status,screenshot
$faelle.findings | Group-Object component,severity | Sort-Object Count -Descending
```
