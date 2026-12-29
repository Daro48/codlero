# codlero

Desktop-App, in der KI-Agenten über einen Chat an einem Projekt arbeiten. Der Entwurf steht in `docs/superpowers/specs/`.

Voraussetzungen: Rust, Microsoft C++ Build Tools, Node.js ab 22.13, Git ab 2.38 und ein Cursor-API-Schlüssel.

## App bauen

```powershell
cd D:\STUDIUM\codlero
npm install
npx tauri build --no-bundle
```

Den Pfad in der ersten Zeile an den eigenen Ordner anpassen. Die fertige App liegt danach in `src-tauri\target\release\codlero.exe`. Sie braucht den Projektordner und Node.js weiterhin, deshalb die Datei nicht verschieben.

Bauen und ein Symbol auf den Desktop legen geht auch in einem Schritt. codlero muss dabei geschlossen sein:

```powershell
npm run desktop
```

## Aus dem Terminal öffnen

`npm run desktop` richtet auch den Befehl `codlero` ein. In einem neu geöffneten Terminal öffnet er die App mit einem Projekt:

```powershell
cd D:\STUDIUM\mein-projekt
codlero .
```

Statt des Punkts geht auch jeder andere Ordner, zum Beispiel `codlero "..\Mein Projekt"`. Läuft die App schon, kommt ihr Fenster nach vorn und wechselt zum Projekt. Ohne Ordner kommt nur das Fenster nach vorn. In Programmen mit eingebautem Terminal wie VS Code kennt erst ein Neustart des Programms den Befehl.

Zum Entfernen diesen Ordner löschen:

```powershell
Remove-Item "$env:LOCALAPPDATA\codlero\bin" -Recurse
```

Danach in den Windows-Einstellungen unter „Umgebungsvariablen für dieses Konto bearbeiten“ den Eintrag `codlero\bin` aus `Path` nehmen. `npm run desktop` richtet beides wieder ein.

## Entwickeln

```powershell
npm run tauri dev   # App starten, lädt Änderungen automatisch neu
npm test            # Alle Tests
```
