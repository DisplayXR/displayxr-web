# Install (or remove) the DisplayXR local-file -> localhost opener.
# Copies this folder to %LOCALAPPDATA%\DisplayXR\local-open and points the
# DisplayXR Browser's HTML ProgId at open.cmd. Requires DisplayXR Browser to be
# the default browser first (Settings -> Default apps), which is what creates
# that ProgId. Re-run after a browser update: Chromium may rewrite the ProgId.
param(
    [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$src = Split-Path -Parent $MyInvocation.MyCommand.Path
$dst = Join-Path $env:LOCALAPPDATA 'DisplayXR\local-open'
$cmd = Join-Path $dst 'open.cmd'
$backup = Join-Path $dst 'progid-backup.json'

function Get-BrowserExe {
    foreach ($view in 'Registry64', 'Registry32') {
        try {
            $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey('LocalMachine', $view)
            $key = $base.OpenSubKey('Software\DisplayXR\Browser')
            if ($key) {
                $p = $key.GetValue('InstallPath')
                if ($p -and (Test-Path (Join-Path $p 'chrome.exe'))) { return (Join-Path $p 'chrome.exe') }
            }
        } catch { }
    }
    return 'C:\Program Files\DisplayXR\Browser\chrome.exe'
}

# The ProgId Windows actually uses for .html, when it is DisplayXR's; Chromium
# may add a per-user suffix, so do not assume the bare name.
function Get-DisplayXRProgId {
    $choice = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.html\UserChoice'
    if (Test-Path $choice) {
        $id = (Get-ItemProperty $choice).ProgId
        if ($id -like 'DisplayXR*') { return $id }
    }
    $found = Get-ChildItem 'HKCU:\Software\Classes' -ErrorAction SilentlyContinue |
        Where-Object { $_.PSChildName -like 'DisplayXRHTML*' } | Select-Object -First 1
    if ($found) { return $found.PSChildName }
    return $null
}

if ($Uninstall) {
    if (Test-Path $backup) {
        $b = Get-Content $backup -Raw | ConvertFrom-Json
        $key = "HKCU:\Software\Classes\$($b.progId)\shell\open\command"
        if (Test-Path $key) { Set-ItemProperty $key -Name '(default)' -Value $b.command }
        Remove-Item $backup
        Write-Output "Restored $($b.progId) to: $($b.command)"
    } else {
        $id = Get-DisplayXRProgId
        if ($id) {
            $key = "HKCU:\Software\Classes\$id\shell\open\command"
            $exe = Get-BrowserExe
            Set-ItemProperty $key -Name '(default)' -Value "`"$exe`" --single-argument %1"
            Write-Output "No backup found; pointed $id at $exe."
        }
    }
    $pidFile = Join-Path $dst 'server.pid'
    if (Test-Path $pidFile) {
        # Only if that PID is still a Python process; a stale PID may be reused.
        $proc = Get-Process -Id ([int](Get-Content $pidFile)) -ErrorAction SilentlyContinue
        if ($proc -and $proc.ProcessName -like 'python*') { Stop-Process -Id $proc.Id }
    }
    Write-Output "Loopback server stopped."
    exit 0
}

$progId = Get-DisplayXRProgId
if (-not $progId) {
    throw "No DisplayXR HTML ProgId found. Set DisplayXR Browser as the default browser first."
}
$key = "HKCU:\Software\Classes\$progId\shell\open\command"
if (-not (Test-Path $key)) {
    throw "$progId has no open command. Set DisplayXR Browser as the default browser again."
}

New-Item -ItemType Directory -Force -Path $dst | Out-Null
foreach ($name in 'server.py', 'launch.py', 'open.cmd') {
    Copy-Item -Force (Join-Path $src $name) (Join-Path $dst $name)
}

# Keep the browser's own command so -Uninstall can put it back exactly.
$current = (Get-ItemProperty $key).'(default)'
if ($current -notlike "*$cmd*") {
    @{ progId = $progId; command = $current } | ConvertTo-Json | Set-Content -Encoding UTF8 $backup
}

# Quote %1 so Explorer keeps "SR Laptop" as one token. launch.py still
# reassembles an unquoted split if some caller omits the quotes.
Set-ItemProperty $key -Name '(default)' -Value "`"$cmd`" --single-argument `"%1`""
Write-Output "Installed on $progId. Local HTML in a project now opens as http://<token>.localhost:17880/... in DisplayXR."
Write-Output "ProgId command: $((Get-ItemProperty $key).'(default)')"
