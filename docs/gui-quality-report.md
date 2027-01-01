# GUI-Qualitätsbericht

**Stand 31.12.2026 · isolierte Arbeitskopie a9 · Basis 979c19b · keine Gesamtfreigabe**

Getestet wurde der verfügbare Produktstand vor dem Zusammenführen der anderen Kopien. Die neuen Oberflächen der anderen GUI-Teams sind hier noch offen. Windows, Node 24.14.1, Edge Headless 159.0.4402.78, Vite 8.4.6. Die App lief mit synthetischen lokalen Tauri-Antworten. Browserzoom wurde über die Layoutfläche bei DPR 1 simuliert. Kein nativer WebView-Test.

## Ausführungen

- `node --test "tests/*.test.ts"` bestand 168 von 168 Tests einschließlich sechs Audit-Tests.
- TypeScript mit `--noEmit` und der Vite-Produktionsbuild in temporären Ordnern waren erfolgreich. Vite warnte vor großen Chunks und dem statischen sowie dynamischen Import von editor-api.ts. Der dokumentierte native Konfigurationsloader wurde ebenfalls geprüft.
- Vollständige Matrix mit `node scripts/gui-audit.mjs --full --zoom=N` in vier getrennten Profilen, je 266 Fälle. Die lokalen Unterordner in `%TEMP%` heißen für 100 % `codlero-audit-iOuy8N`, 125 % `codlero-audit-C1ds9u`, 150 % `codlero-audit-cIRgMc` und 200 % `codlero-audit-XAsJgL`. Je Ordner eine results.json und PNGs. Temporäre Nachweise sind lokal und können durch Systembereinigung entfallen.
- Während der Vollmatrix wurde die Auswertung um zusätzliche Container, Eingabeflächen, Deduplizierung und die Messung der tatsächlichen Beschriftungsbreite erweitert. Diese ergänzenden Hinweise sind nicht rückwirkend in der Vollmatrix enthalten. Der endgültige Schnelllauf bestand 16/16 Fälle (`codlero-audit-nwf3pt`). Mit reduzierter Bewegung liefen zunächst 20/20 Fälle bei 1600×900 und 640×400, 200 %, beide Themes, parallel/settings/keyboard/reopen/approval (`codlero-audit-NSMHJd`). Die letzte Version bestand dieselben zehn Fälle bei 640×400 (`codlero-audit-wmdo1k`).
- Frühere Entwicklungsproben mit unvollständiger Enter-Simulation und fehlendem lsp_detect-Mock wurden korrigiert und wiederholt. Diese Proben zählen nicht zur Matrix.

## Ergebnis der Vollmatrix

| Prüffälle | passed | failed | blocked | not-run |
|---:|---:|---:|---:|---:|
| 1.064 | 896 | 0 | 168 | 0 |

Alle 1.064 Kombinationen waren eindeutig. Die PNG-Abmessungen stimmten mit den gemessenen Viewports überein, Theme und DPR entsprachen den Vorgaben. Die vier temporären Profile wurden entfernt. Für accounts, dialog und notification fehlten jeweils in 56 Fällen die Zielkomponenten settings-cursor, ui-dialog und ui-notification. Die zugehörigen Bilder dokumentieren nur den erreichten Zwischenstand.

Alle 896 automatisch bestandenen Fälle enthalten Hinweise zur Sichtprüfung, unter anderem zu fehlenden Designvariablen. Die Statuswerte bewerten nur die automatischen Erwartungen. Die nachfolgenden Befunde bleiben offen.

## Reproduzierbare Sichtbefunde am Ausgangsstand

| Priorität und Zuständigkeit | Reproduktion | Beobachtung und Erwartung |
|---|---|---|
| Hoch · Chat 3, Editor, src/editor.css | 640×400 Light, 200 %, reduzierte Bewegung, settings. Demo mit Editor und Chat öffnen, Konten einblenden. Bild 1 im Ordner wmdo1k. | „Speichern“ und „Alle speichern“ laufen ineinander. Inhalte 55 und 79px breit bei 51 und 67px breiten Schaltflächen. Erwartet getrennte lesbare Aktionen. An #7 zugestellt. |
| Hoch · Chat 1, src/ide-layout.css, und Chat 2, Composer | 1600×900 Light, 200 %, parallel. Mit offener Seitenleiste und Editor zweiten Chat über #split-button öffnen. Bild 42 im Ordner XAsJgL. | Linker Titel und Eingabe links abgeschnitten, Senden außerhalb der sichtbaren Fläche. Bei effektiv 800×450 liegt die Mitte des rechten Senden-Buttons bei y=476. Bei 320×200 misst #panes 534px Inhalt auf 267px. Erwartet umgebrochene oder umschaltbare Chats mit erreichbaren Aktionen. #12 bereits offline. |
| Mittel · Chat 2, src/chat-ui.css | 1920×1080 Light, 200 %, settings. Seitenleiste und Editor belassen, Konten öffnen. Bild 11 im Ordner XAsJgL. | Gleichzeitig horizontale und vertikale Scrollbalken bei der Agentenauswahl, Plus teilweise verdeckt. Erwartet vollständig sichtbare Steuerung. An #13 zugestellt. |
| Hoch, Reichweite manuell prüfen · Chat 2 und 4 | 640×400 Light, 200 %, reduzierte Bewegung. In approval Schreibanfrage mit Diff auslösen, separat in settings Konten öffnen. Bilder 14 und 11 im Ordner NSMHJd. | Im ersten Ausschnitt fehlen Diff und Entscheidungen, im zweiten sind Kontoaktionen unten abgeschnitten. Erreichbarkeit durch Scrollen und Tastatur offen. Erwartet sichere Erreichbarkeit aller Entscheidungen. #14 und #9 bereits offline. |

## Offene Freigabeschritte

- Nach Merge alle 56 Kombinationen mit allen Szenarien und beiden Bewegungsmodi gemäß [Checkliste](gui-checklist.md) neu ausführen. Konten, Dialog und Benachrichtigung anhand der vereinbarten Test-IDs prüfen. Den tatsächlichen Auslöser des allgemeinen Dialogs am Zielstand bestätigen.
- Die Sichtprüfung erfolgte stichprobenartig. Trefferflächen, Ellipsen, Fokusindikatoren, Kontraste, Design-Tokens und Animationen im zusammengeführten Design nachprüfen. Ein verdeckter Mittelpunkt allein beweist keine Unerreichbarkeit.
- Echten WebView-Zoom, native Sicherheitsdialoge, Größenänderungen per Maus und die vollständige Tastaturreihenfolge in isolierter Umgebung prüfen. Keine echten Konto-, Git- oder Agentenvorgänge ausgeführt.
