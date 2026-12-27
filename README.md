# codlero

Desktop-App, in der KI-Agenten über einen Chat an einem Projekt arbeiten. Der Entwurf steht in `docs/superpowers/specs/`.

Voraussetzungen: Rust, Microsoft C++ Build Tools, Node.js ab 22.13 und ein Cursor-API-Schlüssel.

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

## Entwickeln

```powershell
npm run tauri dev   # App starten, lädt Änderungen automatisch neu
npm test            # Alle Tests
```
