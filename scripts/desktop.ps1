# Legt eine Verknuepfung zur gebauten App auf den Desktop und richtet den Befehl codlero ein.
# Aufruf ueber: npm run desktop. Die Parameter sind nur zum Testen da.
param(
    [string]$Exe = (Join-Path (Split-Path $PSScriptRoot) "src-tauri\target\release\codlero.exe"),
    [string]$Desktop = [Environment]::GetFolderPath("Desktop"),
    [string]$BinDir = (Join-Path $env:LOCALAPPDATA "codlero\bin"),
    # Schluessel unter HKEY_CURRENT_USER, in dem der PATH des Benutzers steht
    [string]$EnvironmentKey = "Environment"
)
$ErrorActionPreference = "Stop"

if (-not (Test-Path -LiteralPath $Exe)) {
    Write-Error "codlero.exe fehlt. Bitte zuerst bauen: npx tauri build --no-bundle"
}

# --- Symbol auf dem Desktop ---

$link = Join-Path $Desktop "codlero.lnk"
$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
$shortcut.TargetPath = $Exe
$shortcut.WorkingDirectory = Split-Path $Exe
$shortcut.Save()
Write-Host "Symbol angelegt: $link"

# --- Befehl codlero ---

# cmd liest die Datei in der Codepage des Terminals. Fuer Umlaute im Pfad wird kurz auf UTF-8 gestellt.
# Netzwerkordner ohne Laufwerksbuchstaben kennt cmd nicht und wechselt dann still nach C:\Windows.
$lines = @(
    '@echo off'
    'rem Angelegt von npm run desktop. Aenderungen gehen beim naechsten Mal verloren.'
    'setlocal'
    'for /f "tokens=2 delims=:." %%p in (''chcp'') do set "codepage=%%p"'
    'chcp 65001 >nul'
    "set `"app=$($Exe.Replace('%', '%%'))`""
    'chcp %codepage% >nul'
    'if not exist "%app%" echo codlero.exe fehlt. Bitte zuerst im Ordner von codlero ausfuehren: npm run desktop>&2& exit /b 1'
    'if not "%~1"=="" if /i "%CD%"=="%SystemRoot%" echo Von hier aus geht das nicht. Netzwerkordner brauchen einen Laufwerksbuchstaben.>&2& exit /b 1'
    'start "" "%app%" %*'
)
New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
$command = Join-Path $BinDir "codlero.cmd"
[IO.File]::WriteAllText($command, ($lines -join "`r`n") + "`r`n", (New-Object Text.UTF8Encoding $false))
Write-Host "Befehl angelegt: $command"

# --- PATH des Benutzers ---

function Get-PlainFolder([string]$entry) {
    [Environment]::ExpandEnvironmentVariables($entry).Trim().Trim('"').TrimEnd('\')
}

$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($EnvironmentKey)
try {
    # Unaufgeloest lesen, sonst wuerden Eintraege wie %USERPROFILE%\bin beim Schreiben fest eingesetzt.
    $path = $key.GetValue("Path", $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    $kind = [Microsoft.Win32.RegistryValueKind]::ExpandString
    if ($null -ne $path) { $kind = $key.GetValueKind("Path") }
    if ($kind -notin "String", "ExpandString") {
        Write-Error "Der PATH des Benutzers hat einen unerwarteten Typ ($kind) und bleibt unveraendert."
    }

    $known = "$path".Split(";") | ForEach-Object { Get-PlainFolder $_ }
    $changed = $known -notcontains (Get-PlainFolder $BinDir)
    if ($changed) {
        $separator = if ("$path" -eq "" -or "$path".EndsWith(";")) { "" } else { ";" }
        $key.SetValue("Path", "$path$separator$BinDir", $kind)
    }
} finally {
    $key.Close()
}

if ($changed) {
    # Ohne diese Nachricht kennen neue Terminals den Ordner erst nach der naechsten Anmeldung.
    $user32 = Add-Type -Namespace Codlero -Name User32 -PassThru -MemberDefinition @"
[DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
public static extern IntPtr SendMessageTimeout(IntPtr window, uint message, UIntPtr wParam, string lParam, uint flags, uint timeout, out UIntPtr result);
"@
    $result = [UIntPtr]::Zero
    $broadcast = [IntPtr]0xffff
    $settingChange = 0x1A
    $abortIfHung = 2
    $user32::SendMessageTimeout($broadcast, $settingChange, [UIntPtr]::Zero, "Environment", $abortIfHung, 5000, [ref]$result) | Out-Null
    Write-Host "In den PATH aufgenommen: $BinDir"
}

Write-Host "Fertig. In einem neu geoeffneten Terminal oeffnet 'codlero .' den aktuellen Ordner in der App."
