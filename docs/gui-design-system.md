# Codlero · Designsystem

`src/styles.css` lädt zuerst `design-system.css`. Komponenten beziehen Werte über CSS-Variablen. Das bestehende `data-theme` am HTML-Element steuert Hell und Dunkel. Die früheren Namen für Radien und `--control` bleiben als Aliase erhalten.

## Farben und Hierarchie

| Zweck | Variable | Hell | Dunkel |
| --- | --- | --- | --- |
| Arbeitsfläche | --bg | #ffffff | #15171a |
| Leisten und Paneele | --surface | #f8f9fa | #1b1d21 |
| Menüs und Dialoge | --surface-raised | #ffffff | #282b30 |
| Gruppierung | --surface-subtle | #f1f3f5 | #202328 |
| Inhalt | --text | #1a1c21 | #e6e7ea |
| Metadaten | --muted | #535b66 | #b0b6c0 |
| Hauptaktion | --accent | #c8102e | #d01a37 |
| Auswahl, Aktivität und Fokus | --blue | #2457b5 | #86aef5 |
| Erfolg | --success | #12663f | #78dba5 |

Rot mit `--on-accent` für die primäre Aktion, für roten Text `--accent-text`. Auswahl mit `--blue-soft` und zusätzlicher Markierung. Fehler und Warnungen mit `--danger` bzw. `--warning` und erklärendem Text. Pro Grenze eine Linie in `--border`. Schatten für schwebende Elemente reservieren.

Der niedrigste berechnete WCAG-Kontrast für Text, Metadaten, Blau, Erfolg, Gefahr und Warnung auf den vier Grundflächen und `--code-bg` beträgt hell 5,69∶1 und dunkel 6,14∶1. Weiß auf Markenrot erreicht 5,88∶1 bzw. 5,41∶1. Eigene Farbkombinationen separat prüfen.

## Maße und Interaktion

- `--space-1` bis `--space-6` ergeben 4 bis 24 px in 4er-Schritten. Radien sm/md/lg sind 4/6/10 px.
- Systemschrift mit 400 für Inhalt, 500 für Aktionen und 600 für Überschriften. `--font-xs/sm/ui/md/lg` entsprechen 11/12/13/14/16 px. Für Code gilt `--mono`.
- Werkzeugleisten nutzen `--toolbar-height` (38 px), Standardaktionen `--control-height` (30 px). Für Symbolaktionen .quiet, Hauptaktionen .primary und destruktive Aktionen .danger verwenden.
- Eingaben und Dropdowns mit `--field-border`. Hover mit `--hover`, beim Drücken stärker abdunkeln. Tastaturfokus mit 2 px in `--focus-ring` und 1 px Abstand. Native disabled-Zustände bleiben sichtbar und gedimmt.
- Farbwechsel mit `--transition-fast` (140 ms). Bei prefers-reduced-motion auf Bewegung verzichten. Dünne Scrollleisten auf transparenten Spuren verwenden.

## Symbole

`import { icon } from "./ui-icons.ts"` liefert `icon(name: string, size?: number): SVGSVGElement`. Standard 16 px, Zeichenfläche 24 × 24, currentColor, Strich 1,75. Unbekannte Namen ergeben info. Das SVG ist dekorativ. Bei sichtbarem Text genügt der Buttontext. Reine Symbolbuttons brauchen einen deutschen Namen.

```ts
button.setAttribute("aria-label", "Datei speichern");
button.replaceChildren(icon("save"));
```

**Namen**  
arrow-up, replace, plus, close, search, settings, files, folder, folder-open, file, git, terminal, chat, bot, send, stop, play, copy, check, chevron-down, chevron-up, chevron-right, more, trash, edit, refresh, warning, error, info, panel-left, panel-right, split, rows, sun, moon, image, lock, user, pin, key, eye, eye-off, log-out, loader, clock, tool, paperclip, save, save-all, undo, file-plus, folder-plus, link

**Aliase**  
x, circle-x, triangle-alert, refresh-cw, pencil, more-horizontal, agent, alert, message, approve, reject, square, columns
