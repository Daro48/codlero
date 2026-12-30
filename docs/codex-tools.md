# Codlero-Werkzeuge in Codex

Geprüft mit der lokalen VS-Code-Erweiterung und codex-cli 0.180.0-alpha.5.1
unter Windows. Grundlage sind das experimentelle JSON-Schema des App-Servers,
die lokale Featureliste und die Werkzeuglisten aus sidecar/host.mjs.

## Registrierung und Verlauf

Bei thread/start übermittelt Codlero die vom Host gelieferten Funktionen als
dynamicTools mit name, description, inputSchema, type=function und
deferLoading=false. Die Planung lässt nur check_team, send_message und
read_terminal zu. Im Arbeitsmodus liefert der gemeinsame Host zusätzlich
share_plan, edit_file und write_file. Die Dateifunktionen bleiben für
Diff-Freigaben und Teamkoordination zuständig. Native Werkzeuge werden
dadurch nicht ersetzt. Die Präferenz für die gemeinsamen Funktionen ist
eine Modellanweisung.

thread/resume und turn/start haben kein Feld dynamicTools. Im geprüften
ClientRequest-Schema gibt es auch keine Methode zum Nachregistrieren.
Codlero setzt die ursprüngliche Thread-ID fort und meldet Fehler, ohne
automatisch eine neue Sitzung anzulegen.

| Ausgangslage | Folge |
| --- | --- |
| Alter Thread ohne Werkzeuge oder mit Teilmenge | Fehlende Funktionen lassen sich beim Fortsetzen nicht ergänzen. |
| Planung → Arbeit | Bei ursprünglich nur drei Funktionen können die Arbeitswerkzeuge fehlen. |
| Arbeit → Planung | Frühere Schreibwerkzeuge können sichtbar bleiben. Der Adapter verweigert ihren Aufruf und native Freigaben. |
| Neuer Arbeitschat | Die sechs Host-Funktionen werden beim Start angeboten. Der bisherige Chat bleibt separat erhalten. |

Die aktuelle Host-Liste begrenzt jeden item/tool/call auch bei fortgesetzten
Sitzungen. Der Adapter akzeptiert nur unbenannte Namensräume und prüft
Argumente gegen die von Codlero genutzten Schemafelder. Textblöcke werden
einzeln als inputText übertragen. isError und Ausnahmen führen zu
success=false. Nach Auftragsende werden offene Aufrufe abgebrochen und
späte Antworten verworfen. Terminaltext gilt als Datenquelle.

Die Sandbox bleibt read-only. Die Freigaberichtlinie bleibt never in der
Planung und on-request bei der Arbeit. Externe MCP-Dienste haben eigene
Berechtigungen. Codlero richtet keine zusätzlichen Dienste ein.

## Vergleich mit der Cursor-SDK-Auswahl

Die lokale Featureliste meldete shell_tool und unified_exec als aktiv.
Die folgenden Möglichkeiten hängen auch vom Modell, der Umgebung und den
Freigaben ab. Die Beispiele beziehen sich auf PowerShell.

| Cursor | Codex in Codlero |
| --- | --- |
| read | Native Shell mit Get-Content für lesbare Dateien. |
| grep | Select-String, bei vorhandener Installation auch ripgrep. |
| glob | Get-ChildItem mit Filter und optionaler Rekursion. Mustersyntax und ignorierte Dateien können abweichen. |
| ls | Get-ChildItem für Verzeichnisse. |
| mcp | Native, bereits konfigurierte Codex-MCP-Server. Cursor-Konfigurationen werden nicht übernommen. Die gemeinsamen Host-Funktionen laufen separat als dynamicTools. |
| shell | Native Befehlsausführung mit bestehender Sandbox und Freigabeprüfung. read_terminal liest separat das App-Terminal. |
| delete | Im Arbeitsmodus über eine native genehmigte Dateiänderung oder einen freigegebenen Befehl. Kein eigenes Codlero-Löschwerkzeug. |
| await | Laufende Befehle innerhalb einer unterstützten unified_exec-Sitzung weiter abfragen. Keine Garantie über Auftragsgrenzen hinweg. |
| readLints | Vorhandene Projekt-Linter über die Shell im Arbeitsmodus aufrufen. Kein direkter Zugriff auf Cursor-Editor-Diagnosen. |
| semSearch | Textsuche und gezieltes Lesen. Kein gleichwertiger semantischer Cursor-Index. |
| webSearch | Der Adapter zeigt native webSearch-Ereignisse an. Verfügbarkeit und Suchmodus hängen vom Anbieter und der Konfiguration ab. |
| webFetch | Seiten über ein verfügbares Webwerkzeug öffnen oder einen erlaubten Netzwerkbefehl verwenden. Kein garantierter Abruf beliebiger URLs. |
| updateTodos | Nativen Modellplan verwenden, sofern angeboten, und Fortschritt im Gespräch festhalten. |
| readTodos | Letzten dokumentierten Plan aus dem Gespräch lesen. Kein separater persistenter Cursor-Aufgabenspeicher. |

## Prüfumfang

Mit `node --test sidecar/codex.test.mjs` laufen simulierte App-Server-Aufrufe
mit echten Team- und Terminaladaptern und simulierten Dateifreigaben.
Der lokale App-Server akzeptierte thread/start mit sechs Funktionsnamen
und vereinfachten Testschemas. Beim sofortigen thread/resume des leeren
Threads meldete er „no rollout found“. Es wurde kein echter turn/start
gesendet. Modellseitige Werkzeugwahl, tatsächliche Aufrufe und Wiederaufnahme
eines gespeicherten Gesprächs wurden daher nur simuliert.
