# Legt eine Verknuepfung zur gebauten App auf den Desktop. Aufruf ueber: npm run desktop
$ErrorActionPreference = "Stop"

$release = Join-Path (Split-Path $PSScriptRoot) "src-tauri\target\release"
$exe = Join-Path $release "codlero.exe"
if (-not (Test-Path $exe)) {
    Write-Error "codlero.exe fehlt. Bitte zuerst bauen: npx tauri build --no-bundle"
}

$link = Join-Path ([Environment]::GetFolderPath("Desktop")) "codlero.lnk"
$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
$shortcut.TargetPath = $exe
$shortcut.WorkingDirectory = $release
$shortcut.Save()
Write-Host "Symbol angelegt: $link"
