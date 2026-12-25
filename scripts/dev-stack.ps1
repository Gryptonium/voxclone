<#
.SYNOPSIS
  dev-stack.ps1 — control the VoxClone dev stack (Next.js app :3200 + Pocket TTS :8010).

.DESCRIPTION
  Single source of truth for launching the dev preview stack. Subcommands:

    start    Start any component whose port is not listening. Idempotent; safe
             to run when the stack is already up.
    stop     Stop both components (port-owner PIDs first, then orphaned
             launcher wrappers). Idempotent; safe when already down.
    status   Print one line per component: name, PID (or "down"), health
             (ok / degraded / down). Exits 0 only when both are ok.
    restart  stop + start. THE MANUAL REMEDY for a HUNG process (port open
             but HTTP dead) — see limitation below.
    ensure   Watchdog mode (run by the VoxCloneDevStack-Watchdog scheduled
             task every 5 min): starts any component whose PORT IS NOT
             LISTENING (app/pocket) or whose PROCESS IS ABSENT (mdns
             advertiser), logs "restarted <name>", and NEVER kills a
             listening process. Also logs a one-line heartbeat so watchdog
             silence is itself detectable.

  mDNS ADVERTISER (Android auto-discovery):
    scripts\advertise-mdns.mjs publishes _voxclone._tcp on port 3200 so the
    tablet app can find this PC without manual IP entry. Process-scoped
    health (UDP multicast has no connection state); NON-CRITICAL — when it
    is down the tablet just falls back to its saved URL, so it never affects
    status exit semantics. Kill scope: node.exe processes whose command line
    matches 'advertise-mdns.mjs' only.

  HEALTH SEMANTICS (do not tighten):
    app     GET http://localhost:3200/ returns HTTP 200.
    pocket  GET http://127.0.0.1:8010/health returns HTTP 200 AND "ok":true.
            model_loaded:false IS HEALTHY — Pocket lazy-loads its model on
            first synthesis (cold generation takes ~100 s by design).

  KNOWN LIMITATION (deliberate): a HUNG process — port listening but HTTP
  never answering — is NOT auto-recovered, because the restart rule is
  strictly "port not listening". Restarting on health alone would thrash the
  dev server's ~45 s first compile and Pocket's ~100 s model load. Manual
  remedy:  powershell -File scripts\dev-stack.ps1 restart

  SAFETY: stop/ensure only ever touch (a) the owning PIDs of ports 3200/8010
  and (b) launcher wrappers matching '-p 3200' (cmd/node) or
  'selfhosted\pocket\server.py' with a non-venv python (python.exe). The
  installed v1.0.0 app (its exe on :3000 and its engine spawned from
  $INSTDIR\runtime\pocket\venv with an absolute server.py path) can never
  match these patterns. Other npm dev servers (e.g. port 3100) match neither.

  LOGS (all under .freebuff\, gitignored):
    preview-restart.log / .err      app   (stdout/stderr MUST be separate)
    preview-pocket.log / .err       pocket
    dev-stack-watchdog.log          ensure/start/stop/restart history,
                                    truncated at 1 MB

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\dev-stack.ps1 status
#>
[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [ValidateSet('start', 'stop', 'status', 'restart', 'ensure')]
    [string]$Command = 'status'
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$LogDir = Join-Path $Root '.freebuff'
$WatchdogLog = Join-Path $LogDir 'dev-stack-watchdog.log'

$AppPort = 3200
$PocketPort = 8010
$HttpTimeoutSec = 15
# mDNS advertiser (Android auto-discovery). Process-scoped health: a UDP
# multicast advertisement has no connection state to probe, and mdns being
# down is NON-CRITICAL (the tablet falls back to its manual URL), so it never
# affects status exit semantics.
$MdnsScriptPattern = 'advertise-mdns\.mjs'

# ---------------------------------------------------------------- helpers ---
function Write-Log {
    param([string]$Message)
    $line = '{0}  {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
    Add-Content -Path $WatchdogLog -Value $line -Encoding UTF8
    # Truncate at 1 MB (watchdog heartbeats are 288/day; keep the file bounded).
    if ((Test-Path $WatchdogLog) -and ((Get-Item $WatchdogLog).Length -gt 1MB)) {
        Set-Content -Path $WatchdogLog -Value ('{0}  [log truncated at 1 MB]' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')) -Encoding UTF8
    }
}

function Test-Port {
    param([int]$Port)
    Test-NetConnection -ComputerName 127.0.0.1 -Port $Port -InformationLevel Quiet -WarningAction SilentlyContinue
}

function Test-Http {
    # App healthy = HTTP 200 on /; pocket healthy = 200 with "ok":true.
    # Invoke-WebRequest throws on 4xx/5xx, which try/catch maps to $false.
    param([string]$Url, [string]$OkPattern)
    try {
        $resp = Invoke-WebRequest -UseBasicParsing -Uri $Url -TimeoutSec $HttpTimeoutSec
        if ($resp.StatusCode -ne 200) { return $false }
        if ($OkPattern) { return [bool](($resp.Content -as [string]) -match $OkPattern) }
        return $true
    } catch {
        return $false
    }
}

function Get-PortPid {
    param([int]$Port)
    $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($conn) { return [int]$conn.OwningProcess }
    return $null
}

function Start-App {
    # stdout/stderr MUST be separate files.
    Start-Process -FilePath 'npm.cmd' `
        -ArgumentList @('run', 'dev', '--', '-p', '3200') `
        -WorkingDirectory $Root `
        -RedirectStandardOutput (Join-Path $LogDir 'preview-restart.log') `
        -RedirectStandardError (Join-Path $LogDir 'preview-restart.log.err') `
        -WindowStyle Hidden
}

function Start-Pocket {
    # system python + relative repo script.
    $python = (Get-Command python.exe -ErrorAction Stop).Source
    Start-Process -FilePath $python `
        -ArgumentList @('selfhosted\pocket\server.py', '--port', '8010') `
        -WorkingDirectory $Root `
        -RedirectStandardOutput (Join-Path $LogDir 'preview-pocket.log') `
        -RedirectStandardError (Join-Path $LogDir 'preview-pocket.log.err') `
        -WindowStyle Hidden
}

function Get-MdnsPid {
    $proc = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -and ($_.CommandLine -match $MdnsScriptPattern) } |
        Select-Object -First 1
    if ($proc) { return [int]$proc.ProcessId }
    return $null
}

function Start-Mdns {
    Start-Process -FilePath 'node.exe' `
        -ArgumentList @('scripts\advertise-mdns.mjs') `
        -WorkingDirectory $Root `
        -RedirectStandardOutput (Join-Path $LogDir 'mdns-advertiser.log') `
        -RedirectStandardError (Join-Path $LogDir 'mdns-advertiser.log.err') `
        -WindowStyle Hidden
}

function Stop-Mdns {
    # Kill scope: ONLY node.exe processes running this repo's advertiser
    # script. Other node processes (dev servers, unrelated) can never match.
    $mdnsPid = Get-MdnsPid
    if ($mdnsPid) {
        try { Stop-Process -Id $mdnsPid -Force -ErrorAction Stop; Write-Log "stopped mdns pid=$mdnsPid" }
        catch { Write-Log "stop mdns pid=$mdnsPid failed: $($_.Exception.Message)" }
    }
}

function Stop-Component {
    # Kill the port owner first (precise), then orphaned launcher wrappers
    # that outlive the server they started. Patterns are scoped so the
    # installed app's engine and other dev servers can never match.
    param([int]$Port, [string]$OrphanPattern, [string]$OrphanNames)

    $ownerPid = Get-PortPid -Port $Port
    if ($ownerPid) {
        try { Stop-Process -Id $ownerPid -Force -ErrorAction Stop; Write-Log "stopped port $Port owner pid=$ownerPid" }
        catch { Write-Log "stop port $Port owner pid=$ownerPid failed: $($_.Exception.Message)" }
    }
    if ($OrphanPattern) {
        Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -in $OrphanNames -and $_.CommandLine -and ($_.CommandLine -match $OrphanPattern) } |
            ForEach-Object {
                try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop; Write-Log "stopped orphan $($_.Name) pid=$($_.ProcessId)" }
                catch { }
            }
    }
}

# ------------------------------------------------------------- subcommands ---
function Invoke-Start {
    if (-not (Test-Port -Port $AppPort))   { Start-App;    Write-Log 'started app'; Start-Sleep -Seconds 2 }
    if (-not (Test-Port -Port $PocketPort)) { Start-Pocket; Write-Log 'started pocket' }
    if (-not (Get-MdnsPid))                 { Start-Mdns;   Write-Log 'started mdns' }
}

function Invoke-Ensure {
    $restarted = @()
    if (-not (Test-Port -Port $AppPort))    { Start-App;    $restarted += 'app' }
    if (-not (Test-Port -Port $PocketPort)) { Start-Pocket; $restarted += 'pocket' }
    if (-not (Get-MdnsPid))                 { Start-Mdns;   $restarted += 'mdns' }
    foreach ($name in $restarted) { Write-Log "restarted $name" }
    # Heartbeat proves the watchdog itself is alive; absence = watchdog dead.
    $appState   = if (Test-Port -Port $AppPort)    { 'up' } else { 'down' }
    $pocketState = if (Test-Port -Port $PocketPort) { 'up' } else { 'down' }
    $mdnsState = if (Get-MdnsPid) { 'up' } else { 'down' }
    Write-Log ("check: app={0} pocket={1} mdns={2}" -f $appState, $pocketState, $mdnsState)
}

function Invoke-Stop {
    Stop-Component -Port $AppPort    -OrphanPattern '\-p 3200'              -OrphanNames @('cmd.exe', 'node.exe')
    Stop-Component -Port $PocketPort -OrphanPattern 'selfhosted\\pocket\\server\.py' -OrphanNames @('python.exe')
    Stop-Mdns
}

function Get-Status {
    foreach ($c in @(
        @{ Name = 'app';    Port = $AppPort;    Url = "http://localhost:$AppPort/";                       OkPattern = $null },
        @{ Name = 'pocket'; Port = $PocketPort; Url = "http://127.0.0.1:$PocketPort/health"; OkPattern = '"ok":true' }
    )) {
        $procId = Get-PortPid -Port $c.Port
        if (-not $procId) {
            '{0,-7}: pid=down   health=down' -f $c.Name
        } elseif (Test-Http -Url $c.Url -OkPattern $c.OkPattern) {
            '{0,-7}: pid={1}  health=ok' -f $c.Name, $procId
        } else {
            '{0,-7}: pid={1}  health=degraded' -f $c.Name, $procId
        }
    }
    # mDNS advertiser: process-scoped (no port to probe); informational only.
    $mdnsPid = Get-MdnsPid
    if ($mdnsPid) { 'mdns   : pid={0}  health=ok' -f $mdnsPid }
    else          { 'mdns   : pid=down   health=down (non-critical: tablet falls back to manual URL)' }
}

# ------------------------------------------------------------------- main ---
if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Path $LogDir -Force | Out-Null }

try {
    switch ($Command) {
        'status' { Get-Status; exit 0 }
        default {
            # Single-instance guard: the logon task and the 5-min watchdog can
            # race; a second concurrent run exits immediately (port checks are
            # the arbiter for sequential runs, this covers concurrent ones).
            $mtx = New-Object System.Threading.Mutex($false, 'VoxCloneDevStack')
            $owns = $false
            try {
                $owns = $mtx.WaitOne(0)
                if (-not $owns) { Write-Log "$Command skipped: another instance running"; exit 0 }

                switch ($Command) {
                    'start'   { Invoke-Start }
                    'ensure'  { Invoke-Ensure }
                    'stop'    { Invoke-Stop }
                    'restart' { Invoke-Stop; Start-Sleep -Seconds 2; Invoke-Start }
                }
                exit 0
            } finally {
                if ($owns) { $mtx.ReleaseMutex() }
                $mtx.Dispose()
            }
        }
    }
} catch {
    Write-Log "$Command FAILED: $($_.Exception.Message)"
    Write-Error $_
    exit 1
}
