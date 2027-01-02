import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

process.chdir(fileURLToPath(new URL("../",import.meta.url)));
const path = "tests/production-e2e/results.json";
const run = existsSync(path) ? JSON.parse(readFileSync(path,"utf8")) : {rows:[]};
const head = spawnSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).stdout?.trim();
const rows = [];
const status = /^(PASS|FAIL|BLOCKED|NOT_RUN)$/;
const add = (...cells) => rows.push(cells);
const table = list => [
  "| ID | Szenario | Befehl | Status | Ergebnis | Nachweis |",
  "|---|---|---|---|---|---|",
  ...list.map(row=>"| "+row.map(s=>String(s).replaceAll("|","&#124;").replace(/\s+/g," ")).join(" | ")+" |")
].join("\n");
const lookup = id => run.rows.find(r=>r.id===id);
const passed = id => lookup(id)?.status==="PASS";
for (const [i,name,cmd] of [
  [1,"Gesamttests","npm test"],[2,"Node separat","node --test tests/*.test.ts"],
  [3,"Sidecar separat","npm test --prefix sidecar"],[4,"Rust separat","cargo test --manifest-path src-tauri/Cargo.toml"],
  [5,"Web-Build","npm run build"],[6,"Browser","node tests/production-e2e/browser.mjs"],
  [7,"Release","npm run tauri -- build --no-bundle"]
]) {
  const id = "QA-00"+i;
  const r = lookup(id);
  if (!r) {
    const covered = i>=2 && i<=4 && passed("QA-001");
    add(id,name,cmd,"NOT_RUN",covered?"Kein separater Wiederholungslauf":"Kein Ergebnis",covered?"In QA-001 enthalten":path);
    continue;
  }
  if (!status.test(r.status)) throw Error(id);
  add(id,r.scenario,r.command,r.status,r.stats.join(" / ") || "Exit "+r.exit,
    ["[Rohdaten](../"+path+")",r.at,r.exit===undefined?"Aggregat":"Exit "+r.exit,...r.evidence].join(" · "));
}
add("QA-008","Native Desktop-Sitzung","Release-EXE interaktiv prüfen","NOT_RUN","WebView, IPC und PTY gemeinsam offen","QA-006 simuliert Tauri");
const own = rows.slice();
const sources = [];
for (const [i,name] of [[9,"performance"],[10,"security"]]) {
  const file = "production-"+name+".md";
  const location = "docs/"+file;
  const found = existsSync(location);
  const external = [];
  if (found) {
    for (const line of readFileSync(location,"utf8").split(/\r?\n/)) {
      const cells = line.trim().replace(/^\||\|$/g,"").split(/(?<!\\)\|/).map(x=>x.trim());
      if (cells.length===6 && status.test(cells[3])) {
        cells[5] += " (["+name+"]("+file+"))";
        external.push(cells);
      }
    }
  }
  sources.push(external.length);
  add("QA-"+String(i).padStart(3,"0"),"Import "+name,"node scripts/production-report.mjs",
    external.length?"PASS":"BLOCKED",!found?"Bericht fehlt":external.length+" Tabellenzeilen übernommen",location);
  rows.push(...external);
}
const ok = ["QA-001","QA-005","QA-006","QA-007"].every(passed) && run.finished && run.head===head;
const failures = own.filter(r=>r[3]==="FAIL" || r[3]==="BLOCKED").map(r=>r[0]);
const confirmed = [];
if (passed("QA-001") || passed("QA-002")) confirmed.push(
  "Die Node-Suite prüfte reale Dateizugriffe mit rund 2,4 MB UTF-8-Daten und simulierter Revisionskontrolle. Sie deckt externe Konflikte, späte Speicherantworten, einmalige Terminalfreigabe, ungespeicherte Eingaben und Tab- und Positionswiederherstellung unter Windows ab. Ein Neustart mit Entwurfsrettung bleibt offen.");
if (passed("QA-005")) confirmed.push("TypeScript und der Vite-Produktionsbuild liefen erfolgreich.");
if (passed("QA-006")) confirmed.push(
  "Edge/Chromium prüfte bei 1600×1000 und 800×600 Projektwechsel, Speichern und echte Monaco-TypeScript-Diagnosen vor, während und nach einem Syntaxfehler. Der Test ergänzt den IDE-Treiber im Speicher. Tauri und die Erkennung externer Sprachserver sind simuliert.");
if (passed("QA-007")) confirmed.push("Tauri erzeugte den Release-Build ohne Installationspaket. Ein Starttest steht aus.");
writeFileSync("docs/production-quality-report.md", `# Produktionsqualität von Codlero

**Keine Produktionsfreigabe.** ${ok?"Die automatisierten Kernprüfungen liefen erfolgreich.":"Der vollständige automatisierte Nachweis für den aktuellen Stand fehlt."} Eine native Desktop-Sitzung und die Abnahme des zusammengeführten Stands sind offen.

## Prüfstand

${run.branch??"Unbekannter Branch"} auf ${run.head??"unbekannter Basis"} inklusive lokaler QA-Dateien. ${run.platform??"–"} / ${run.node??"–"}. UTC ${run.started??"–"} bis ${run.finished??"offen"}. ${head!==run.head?"Achtung, HEAD weicht ab.":""}
QA-001 führt npm test separat aus. Zahlen der Wiederholungen nicht addieren. Cargo nutzt zwei Jobs. Mit --resume fehlende Prüfungen fortsetzen oder einzelne IDs als Argument wiederholen. Übersprungene Fälle zählen nicht als bestanden.

${lookup("QA-001")?.status==="FAIL" && lookup("QA-001").evidence.some(x=>x.includes("Cursor trennt")) ? "Der npm-Gesamtlauf endete nach der Node-Suite im Sidecar mit denselben beiden Ask-Fehlern wie QA-003. Die Verkettung mit && verhinderte den Rust-Schritt. Für Rust gilt ausschließlich der separate Nachweis QA-004." : ""}

## Historische Befunde, getrennt vom aktuellen Lauf

Archiv results-42aaa96.json aus 14b82ed (Basis 42aaa96) – Node 193/195, zwei übersprungen. Sidecar 57/58, UTF-8-Timeout nach 4,37 s.

Archiv aus 8bb682a.

Geprüfter HEAD 05b5288 am 01.01.2027, Windows, Node 24.14.1. Archiv in tests/production-e2e/results-8bb682a.json. Die Wiederholung zählt nicht zusätzlich.

ID | Szenario | Befehl | Status | Ergebnis | Nachweis
--- | --- | --- | --- | --- | ---
QA-001 | Gesamtlauf | npm test | FAIL | Sidecar 57/58, große UTF-8-Datei mit langer Zeile und Abschnittsgrenzen nach 5,26 s mit ERR_SCRIPT_EXECUTION_TIMEOUT abgebrochen | ask-reader.test.mjs:45
QA-002 | Node | node --test tests/*.test.ts | PASS | 188/190 bestanden, Browser-Streaming mit Freigaben und schmale Panels bei 200 % übersprungen | Archiv QA-002

Rust, Monaco-Worker, Webbuild, Tauri-Build und Desktopbetrieb sind im Archiv unbelegt.

## Ergänzende Befunde

Historischer Performancebericht aus codlero/8fd860bd-dfe9ccea-a1 (e7a5fea), docs/production-performance.md, PERF-001 bis 003 unter paralleler Last. Bei 3.000 Tabs sank der Median der Folgestarts von 12,26 auf 2,13 ms. Der Erststart stieg von 12,37 auf 58,99 ms und RSS von 67.203.072 auf 72.048.640 Bytes. Gemischte Tabnamen benötigten 5,90 statt 651,82 ms.

Historischer Fehler PERF-013 (FAIL) – Bei fehlgeschlagener Abmeldung verliert das Frontend den Namen des Dateiwächters. Ein verbleibender Watcher ist unbestätigt. PERF-015 bis 017 (NOT_RUN) – PTY-Prozessbaum, Desktop-Profiling und echter Absturz mit WebView-Speicher blieben offen.

P1 – Dateiwächter und UTF-8-Timeout unter Last nachprüfen. Ein einzelner erfolgreicher Wiederholungslauf schließt den Fehler nicht aus. P2 – Erststart und Speicher erneut messen.

## Bewertung der vorliegenden Änderungen

${run.head?.startsWith("bf7d656") ? `Der aktuelle Performancebericht (PERF-018 bis 022) misst bei zwölf Node-Prozessen eine erste Wiederherstellung von 3,50 statt 40,48 ms und Folgeläufe von 2,40 statt 18,41 ms. Vor der Speicherbereinigung lag der RSS-Zuwachs 159.744 Bytes höher. Die 23 Wiederherstellungstests und die simulierte Worker-Freigabe belegen keine native Speichergrenze.

P0 – In sidecar/host.mjs:553 wird result.error?.message direkt weitergereicht. Der historische Bericht a34d479 (SEC-010) und der aktuelle Quelltext zeigen damit ein Risiko für die Ausgabe vertraulicher Fehlerdetails. Ein konkreter Datenabfluss ist nicht belegt. Vor Freigabe Fehlerausgabe begrenzen und mit sensiblen Testwerten prüfen. Die parallelen Sicherheitsänderungen sind hier nicht enthalten.` : "Fachbefunde für die neue Basis erneut abgleichen."}

${lookup("QA-003")?.stats.includes("ℹ pass 74") && lookup("QA-003").evidence.some(x=>x.includes("Cursor trennt")) ? "P0 – Die Tests zur Ask-Isolation (sidecar/codex.test.mjs:103) und zum Wechsel zwischen Arbeit und Ask (sidecar/host.test.mjs:88) scheiterten. Werkzeugumfang und erwartete Freigaben abgleichen. Das allein belegt keinen unbefugten Schreibzugriff. Der Test der großen UTF-8-Datei mit langer Zeile bestand in diesem Lauf. Spätere Änderungen anderer Arbeitskopien sind davon ausgenommen." : ""}

Die Browser-Vorläufe unter results-*.json dokumentieren Anpassungen am Testtreiber für Panelbelegung, offene Dialoge, Ordnerauswahl und Windows-Zeilenenden. Für QA-006 zählt der letzte Lauf in results.json.

## Bestätigter Umfang

${confirmed.join("\n\n")||"Keine bestätigten Szenarien."}

## Prüfnachweise

${table(own)}

## Weitere Arbeitsstände

Für die parallel bearbeiteten Sicherheitsänderungen liegt hier keine gemeinsame Abnahme vor. PTY-Prozessbaum, native WebView und Dateiwächter nach Projektwechsel sind ungeprüft. Importstatus belegt nur die Übernahme der Tabellen. Die jeweiligen Prüfumgebungen und Revisionen stehen im verlinkten Original.

${table(rows.slice(own.length))}

## Prioritäten und erneute Gesamtprüfung

- P0 – ${failures.length?"Fehler oder Blockaden klären und erneut prüfen ("+failures.join(", ")+").":"Keine gemeldeten Fehler oder Blockaden."} ${sources.every(Boolean)?"Fremdergebnisse am gemeinsamen Stand abgleichen.":"Fehlende Fachnachweise nach der Zusammenführung ergänzen."}
- P1 – Übersprungene Fälle anhand der Rohdaten bewerten. In der Windows-EXE zwei gleichnamige Dateien in verschiedenen Projekten öffnen, während des Speicherns wechseln, Terminalziel prüfen, extern ändern und nach Neustart den ungespeicherten Entwurf vergleichen. Keine fremden Schreibzugriffe oder Prozessstarts zulassen.
- Nach Zusammenführung aller drei Arbeitsstände die Abhängigkeiten aus beiden Lockdateien installieren, beide Fachberichte aktualisieren und im Projektordner zuerst \`node scripts/production-check.mjs\`, auch bei Fehlern anschließend \`node scripts/production-report.mjs\` ausführen. Neue Revision, Zeitstempel, Skip-Gründe und Desktop-Protokoll vor Freigabe prüfen. Dieser Bericht beansprucht keine gemeinsame Abnahme.
`);
