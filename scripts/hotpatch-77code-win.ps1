<#
.SYNOPSIS
  Build and hot-patch local Windows 77 Code installation (app.asar / server.asar).

.DESCRIPTION
  Fast local hotpatch loop without rebuilding NSIS or reinstalling production node_modules.
  Reuses extracted asar base directories under a pure-ASCII cache root to avoid @electron/asar
  glob issues when Windows TMP/TEMP contains non-ASCII user directory names.

.EXAMPLE
  # Auto-detect changed scope (web / server / desktop / all), build, and apply
  pwsh -File scripts/hotpatch-77code-win.ps1

.EXAMPLE
  # Build & stage web-only update without closing 77 Code (safe inside 77 Code terminal)
  pwsh -File scripts/hotpatch-77code-win.ps1 -Scope web -StageOnly

.EXAMPLE
  # Apply previously staged .new asar files in an external terminal and relaunch 77 Code
  pwsh -File scripts/hotpatch-77code-win.ps1 -ApplyOnly -ForceRestart

.EXAMPLE
  # Roll back to the most recent backup
  pwsh -File scripts/hotpatch-77code-win.ps1 -Rollback -ForceRestart
#>
param(
  [ValidateSet("auto", "web", "server", "desktop", "all")]
  [string]$Scope = "auto",
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "Programs\t3code"),
  [string]$CacheRoot = $(
    $tmpRoot = if ($env:AGENT_TMP_ROOT) { $env:AGENT_TMP_ROOT } else { "D:\agenttmp" }
    Join-Path $tmpRoot "77code-hotpatch"
  ),
  [switch]$StageOnly,
  [switch]$ApplyOnly,
  [switch]$Rollback,
  [string]$BackupDir = "",
  [switch]$RefreshBase,
  [switch]$ForceRestart,
  [switch]$NoLaunch
)

$ErrorActionPreference = "Stop"

if ($StageOnly -and $ApplyOnly) {
  throw "Cannot combine -StageOnly and -ApplyOnly."
}
if ($Rollback -and ($StageOnly -or $ApplyOnly)) {
  throw "Cannot combine -Rollback with -StageOnly or -ApplyOnly."
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$resourcesDir = Join-Path $InstallDir "resources"
$exePath = Join-Path $InstallDir "77 Code.exe"
$stagedDir = Join-Path $CacheRoot "staged"
$backupsRoot = Join-Path $CacheRoot "backups"
$stateFile = Join-Path $CacheRoot "state.json"
$asciiTmp = Join-Path $CacheRoot "tmp"

if (-not (Test-Path $resourcesDir)) {
  throw "77 Code resources directory not found: $resourcesDir"
}

New-Item -ItemType Directory -Force -Path $CacheRoot, $stagedDir, $backupsRoot, $asciiTmp | Out-Null

# Force pure-ASCII TMP/TEMP so @electron/asar globs work under non-ASCII Windows usernames.
$env:TMP = $asciiTmp
$env:TEMP = $asciiTmp

function Read-JsonFile {
  param([string]$Path)
  if (-not (Test-Path $Path)) { return $null }
  try {
    return Get-Content $Path -Raw -Encoding UTF8 | ConvertFrom-Json
  } catch {
    return $null
  }
}

function Write-JsonFile {
  param([string]$Path, [object]$Data)
  $Data | ConvertTo-Json -Depth 10 | Set-Content -Path $Path -Encoding UTF8
}

function Get-FileStamp {
  param([string]$Path)
  if (-not (Test-Path $Path)) { return $null }
  $item = Get-Item $Path
  return [ordered]@{
    length = [int64]$item.Length
    mtimeUtc = $item.LastWriteTimeUtc.ToString("o")
  }
}

function Test-SameStamp {
  param($A, $B)
  if ($null -eq $A -or $null -eq $B) { return $false }
  return ([int64]$A.length -eq [int64]$B.length) -and ([string]$A.mtimeUtc -eq [string]$B.mtimeUtc)
}

function Test-RunningInsideTargetApp {
  param([string]$TargetExePath)
  $normalizedTarget = [System.IO.Path]::GetFullPath($TargetExePath).ToLowerInvariant()
  try {
    $procs = Get-CimInstance Win32_Process -ErrorAction Stop
    $byPid = @{}
    foreach ($p in $procs) {
      $byPid[[int]$p.ProcessId] = $p
    }
    $cursor = $PID
    $visited = New-Object System.Collections.Generic.HashSet[int]
    while ($cursor -and $visited.Add($cursor) -and $byPid.ContainsKey($cursor)) {
      $proc = $byPid[$cursor]
      if ($proc.ExecutablePath) {
        $exe = [System.IO.Path]::GetFullPath($proc.ExecutablePath).ToLowerInvariant()
        if ($exe -eq $normalizedTarget) {
          return $true
        }
      }
      $cursor = [int]$proc.ParentProcessId
    }
  } catch {
    return $false
  }
  return $false
}

function Get-TargetAppProcesses {
  param([string]$TargetExePath)
  $normalizedTarget = [System.IO.Path]::GetFullPath($TargetExePath).ToLowerInvariant()
  $matches = @()
  foreach ($proc in (Get-CimInstance Win32_Process -Filter "Name = '77 Code.exe'" -ErrorAction SilentlyContinue)) {
    if ($proc.ExecutablePath) {
      $exe = [System.IO.Path]::GetFullPath($proc.ExecutablePath).ToLowerInvariant()
      if ($exe -eq $normalizedTarget) {
        $matches += $proc
      }
    }
  }
  return $matches
}

function Stop-TargetApp {
  param([string]$TargetExePath, [switch]$Force)
  $running = @(Get-TargetAppProcesses -TargetExePath $TargetExePath)
  if ($running.Count -eq 0) {
    return
  }

  if (Test-RunningInsideTargetApp -TargetExePath $TargetExePath) {
    throw "Refusing to close 77 Code from a shell running inside 77 Code. Run this in an external PowerShell window:`n  pwsh -File `"$PSCommandPath`" -ApplyOnly -ForceRestart"
  }

  if (-not $Force) {
    Write-Host ""
    Write-Host "77 Code is currently running ($($running.Count) process(es))." -ForegroundColor Yellow
    Read-Host "Press Enter to close 77 Code and apply the hotpatch (Ctrl+C to cancel)" | Out-Null
  }

  Write-Host "Closing 77 Code..."
  foreach ($proc in $running) {
    try {
      $p = Get-Process -Id $proc.ProcessId -ErrorAction SilentlyContinue
      if ($p -and $p.MainWindowHandle -ne 0) {
        $null = $p.CloseMainWindow()
      }
    } catch {}
  }

  $deadline = (Get-Date).AddSeconds(8)
  while ((Get-Date) -lt $deadline) {
    $left = @(Get-TargetAppProcesses -TargetExePath $TargetExePath)
    if ($left.Count -eq 0) { break }
    Start-Sleep -Milliseconds 250
  }

  $remaining = @(Get-TargetAppProcesses -TargetExePath $TargetExePath)
  if ($remaining.Count -gt 0) {
    foreach ($proc in $remaining) {
      try {
        Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
      } catch {}
    }
    Start-Sleep -Milliseconds 600
  }
}

function Invoke-AsarHelper {
  param(
    [ValidateSet("extract", "pack", "verify")]
    [string]$Action,
    [string]$Source,
    [string]$Target,
    [string[]]$RequiredEntries = @()
  )
  $helperScript = @'
const fs = require("node:fs");
const path = require("node:path");
const [repoRoot, action, src, dst, requiredJson] = process.argv.slice(1);
const pnpmDir = path.join(repoRoot, "node_modules", ".pnpm");
const asarEntry = fs.readdirSync(pnpmDir).find((d) => d.startsWith("@electron+asar@"));
if (!asarEntry) {
  throw new Error("Could not locate @electron/asar under node_modules/.pnpm");
}
const asar = require(path.join(pnpmDir, asarEntry, "node_modules", "@electron", "asar"));

(async () => {
  if (action === "extract") {
    fs.rmSync(dst, { recursive: true, force: true });
    fs.mkdirSync(dst, { recursive: true });
    asar.extractAll(src, dst);
    console.log(`[asar] Extracted ${src} -> ${dst}`);
  } else if (action === "pack") {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.rmSync(dst, { force: true });
    await asar.createPackage(src, dst);
    const sizeMb = (fs.statSync(dst).size / (1024 * 1024)).toFixed(2);
    console.log(`[asar] Packed ${dst} (${sizeMb} MB)`);
  } else if (action === "verify") {
    const required = JSON.parse(requiredJson);
    const list = new Set(asar.listPackage(src).map((p) => p.replace(/\\/g, "/").replace(/^\/+/, "")));
    const missing = required.filter((entry) => !list.has(entry));
    if (missing.length > 0) {
      throw new Error(`Archive ${src} is missing required entries: ${missing.join(", ")}`);
    }
    console.log(`[asar] Verified ${src} (${list.size} entries)`);
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
'@
  $requiredJson = ConvertTo-Json -Compress -InputObject @($RequiredEntries)
  node -e $helperScript -- $repoRoot $Action $Source $Target $requiredJson | Out-Host
  if ($LASTEXITCODE -ne 0) {
    throw "Asar helper failed during '$Action'."
  }
}

function Copy-DirectoryClean {
  param([string]$SourceDir, [string]$DestDir)
  if (-not (Test-Path $SourceDir)) {
    throw "Source directory does not exist: $SourceDir"
  }
  if (Test-Path $DestDir) {
    Remove-Item -Recurse -Force $DestDir
  }
  New-Item -ItemType Directory -Force -Path $DestDir | Out-Null
  Copy-Item -Path (Join-Path $SourceDir "*") -Destination $DestDir -Recurse -Force
}

function Apply-ProductionWebIcons {
  param([string]$ClientDir)
  $iconMap = @{
    "assets\prod\t3-black-web-favicon.ico"       = "favicon.ico"
    "assets\prod\t3-black-web-favicon-16x16.png" = "favicon-16x16.png"
    "assets\prod\t3-black-web-favicon-32x32.png" = "favicon-32x32.png"
    "assets\prod\t3-black-web-apple-touch-180.png" = "apple-touch-icon.png"
    "assets\prod\t3-black-web-icon-192x192.png"  = "icon-192x192.png"
    "assets\prod\t3-black-web-icon-512x512.png"  = "icon-512x512.png"
  }
  foreach ($kv in $iconMap.GetEnumerator()) {
    $src = Join-Path $repoRoot $kv.Key
    $dst = Join-Path $ClientDir $kv.Value
    if (Test-Path $src) {
      Copy-Item -Path $src -Destination $dst -Force
    }
  }
}

function Resolve-EffectiveScopes {
  param([string]$RequestedScope, $State)
  switch ($RequestedScope) {
    "web"     { return @{ web = $true; server = $false; desktop = $false } }
    "server"  { return @{ web = $true; server = $true;  desktop = $false } }
    "desktop" { return @{ web = $false; server = $false; desktop = $true } }
    "all"     { return @{ web = $true; server = $true;  desktop = $true } }
    "auto" {
      $changed = @()
      $lastCommit = if ($State -and $State.lastPatchedCommit) { [string]$State.lastPatchedCommit } else { "" }
      if ($lastCommit) {
        $null = git rev-parse --verify "$lastCommit^{commit}" 2>$null
        if ($LASTEXITCODE -eq 0) {
          $changed += @(git diff --name-only "$lastCommit" HEAD 2>$null)
        }
      }
      $changed += @(git diff --name-only HEAD 2>$null)
      $changed += @(git ls-files --others --exclude-standard 2>$null)
      $changed = @($changed | Where-Object { $_ } | Sort-Object -Unique)

      if ($changed.Count -eq 0) {
        Write-Host "[auto] No changed files detected since last hotpatch; defaulting to web." -ForegroundColor Cyan
        return @{ web = $true; server = $false; desktop = $false }
      }

      $needWeb = $false
      $needServer = $false
      $needDesktop = $false
      foreach ($file in $changed) {
        if ($file -like "apps/web/*") { $needWeb = $true }
        elseif ($file -like "apps/server/*") { $needServer = $true }
        elseif ($file -like "apps/desktop/*") { $needDesktop = $true }
        elseif ($file -like "packages/contracts/*" -or $file -like "packages/shared/*") {
          $needWeb = $true; $needServer = $true; $needDesktop = $true
        }
        elseif ($file -like "packages/client-runtime/*") {
          $needWeb = $true
        }
        elseif ($file -like "packages/*") {
          $needServer = $true
        }
      }
      if (-not ($needWeb -or $needServer -or $needDesktop)) {
        Write-Host "[auto] Changed files do not touch web/server/desktop; defaulting to web." -ForegroundColor Cyan
        $needWeb = $true
      }
      if ($needServer) {
        # Building server re-creates apps/server/dist, so ensure web client is bundled too.
        $needWeb = $true
      }
      return @{ web = $needWeb; server = $needServer; desktop = $needDesktop }
    }
  }
}

function Ensure-ExtractedBase {
  param(
    [string]$Kind, # "server" | "app"
    [string]$InstalledAsarPath,
    $State
  )
  $baseDir = Join-Path $CacheRoot "base-$Kind"
  $metaPath = Join-Path $CacheRoot "base-$Kind.meta.json"
  $currentStamp = Get-FileStamp $InstalledAsarPath
  $meta = Read-JsonFile $metaPath

  $canReuse = (-not $RefreshBase) -and (Test-Path $baseDir) -and ($null -ne $meta) -and (
    (Test-SameStamp $currentStamp $meta.sourceStamp) -or
    ($State -and (Test-SameStamp $currentStamp $State.("lastInstalled_" + $Kind)))
  )

  if ($canReuse) {
    Write-Host "[cache] Reusing extracted $Kind base: $baseDir" -ForegroundColor DarkGray
    return $baseDir
  }

  Write-Host "[cache] Extracting installed $Kind.asar into $baseDir..."
  Invoke-AsarHelper -Action "extract" -Source $InstalledAsarPath -Target $baseDir
  Write-JsonFile -Path $metaPath -Data ([ordered]@{
    extractedAtUtc = (Get-Date).ToUniversalTime().ToString("o")
    sourceStamp = $currentStamp
  })
  return $baseDir
}

function Backup-InstalledResources {
  param([string[]]$AsarNames)
  $timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
  $backupTarget = Join-Path $backupsRoot $timestamp
  New-Item -ItemType Directory -Force -Path $backupTarget | Out-Null

  $originalDir = Join-Path $backupsRoot "original"
  if (-not (Test-Path $originalDir)) {
    New-Item -ItemType Directory -Force -Path $originalDir | Out-Null
    foreach ($name in @("app.asar", "server.asar")) {
      $src = Join-Path $resourcesDir $name
      if (Test-Path $src) {
        Copy-Item -Path $src -Destination (Join-Path $originalDir $name) -Force
      }
    }
    Write-Host "[backup] Saved first-time baseline backup to $originalDir"
  }

  foreach ($name in $AsarNames) {
    $src = Join-Path $resourcesDir $name
    if (Test-Path $src) {
      Copy-Item -Path $src -Destination (Join-Path $backupTarget $name) -Force
    }
  }
  Write-Host "[backup] Saved pre-patch backup to $backupTarget"
  return $backupTarget
}

function Apply-StagedArtifacts {
  $manifestPath = Join-Path $stagedDir "manifest.json"
  $manifest = Read-JsonFile $manifestPath
  if ($null -eq $manifest) {
    throw "No staged hotpatch found at $manifestPath. Run without -ApplyOnly first."
  }

  $asarNames = @()
  if ($manifest.hasServerAsar) { $asarNames += "server.asar" }
  if ($manifest.hasAppAsar) { $asarNames += "app.asar" }
  if ($asarNames.Count -eq 0) {
    throw "Staged manifest lists no asar files to apply."
  }

  foreach ($name in $asarNames) {
    $stagedFile = Join-Path $stagedDir "$name.new"
    if (-not (Test-Path $stagedFile)) {
      throw "Missing staged artifact: $stagedFile"
    }
  }

  Stop-TargetApp -TargetExePath $exePath -Force:$ForceRestart
  $null = Backup-InstalledResources -AsarNames $asarNames

  foreach ($name in $asarNames) {
    $stagedFile = Join-Path $stagedDir "$name.new"
    $destFile = Join-Path $resourcesDir $name
    Copy-Item -Path $stagedFile -Destination $destFile -Force
    Write-Host "[apply] Replaced $destFile" -ForegroundColor Green
  }

  if ($manifest.clearServerCompileCache) {
    $compileCacheDir = Join-Path $resourcesDir "server-compile-cache"
    if (Test-Path $compileCacheDir) {
      Remove-Item -Recurse -Force $compileCacheDir
      Write-Host "[apply] Cleared stale server-compile-cache"
    }
  }

  $state = Read-JsonFile $stateFile
  $nextState = [ordered]@{
    lastPatchedAtUtc    = (Get-Date).ToUniversalTime().ToString("o")
    lastPatchedCommit   = $manifest.commit
    lastScopes          = $manifest.scopes
    lastInstalled_server = Get-FileStamp (Join-Path $resourcesDir "server.asar")
    lastInstalled_app    = Get-FileStamp (Join-Path $resourcesDir "app.asar")
  }
  if ($state -and -not $manifest.hasServerAsar -and $state.lastInstalled_server) {
    $nextState.lastInstalled_server = $state.lastInstalled_server
  }
  if ($state -and -not $manifest.hasAppAsar -and $state.lastInstalled_app) {
    $nextState.lastInstalled_app = $state.lastInstalled_app
  }
  Write-JsonFile -Path $stateFile -Data $nextState

  if (-not $NoLaunch -and (Test-Path $exePath)) {
    Write-Host "[launch] Starting $exePath..."
    Start-Process -FilePath $exePath
  }
  Write-Host "Hotpatch applied successfully ($($manifest.commit))." -ForegroundColor Green
}

Push-Location $repoRoot
try {
  if ($Rollback) {
    $sourceBackup = if ($BackupDir) {
      $BackupDir
    } else {
      $latest = Get-ChildItem $backupsRoot -Directory |
        Where-Object { $_.Name -ne "original" } |
        Sort-Object Name -Descending |
        Select-Object -First 1
      if ($latest) { $latest.FullName } else { Join-Path $backupsRoot "original" }
    }
    if (-not (Test-Path $sourceBackup)) {
      throw "Backup directory not found: $sourceBackup"
    }
    $files = @(Get-ChildItem $sourceBackup -File -Filter "*.asar")
    if ($files.Count -eq 0) {
      throw "No .asar files found in backup directory: $sourceBackup"
    }
    Stop-TargetApp -TargetExePath $exePath -Force:$ForceRestart
    foreach ($file in $files) {
      $dest = Join-Path $resourcesDir $file.Name
      Copy-Item -Path $file.FullName -Destination $dest -Force
      Write-Host "[rollback] Restored $dest from $sourceBackup" -ForegroundColor Green
    }
    if (-not $NoLaunch -and (Test-Path $exePath)) {
      Start-Process -FilePath $exePath
    }
    Write-Host "Rollback complete." -ForegroundColor Green
    exit 0
  }

  if ($ApplyOnly) {
    Apply-StagedArtifacts
    exit 0
  }

  $state = Read-JsonFile $stateFile
  $scopes = Resolve-EffectiveScopes -RequestedScope $Scope -State $state
  $scopeLabels = @()
  if ($scopes.web) { $scopeLabels += "web" }
  if ($scopes.server) { $scopeLabels += "server" }
  if ($scopes.desktop) { $scopeLabels += "desktop" }
  Write-Host "=== 77 Code Local Hotpatch [scope: $($scopeLabels -join ', ')] ===" -ForegroundColor Cyan

  $pkg = Get-Content (Join-Path $repoRoot "apps\desktop\package.json") -Raw | ConvertFrom-Json
  $env:APP_VERSION = "$($pkg.version)".Trim()
  $env:T3CODE_TELEMETRY_CHANNEL = "dev"

  if ($scopes.web) {
    Write-Host "[build] Building @t3tools/web..."
    vp run --filter @t3tools/web build
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  }

  if ($scopes.server) {
    Write-Host "[build] Building apps/server bundle..."
    vp run --filter t3 build:bundle
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  }

  if ($scopes.desktop) {
    Write-Host "[build] Building @t3tools/desktop bundle..."
    Push-Location (Join-Path $repoRoot "apps\desktop")
    try {
      node scripts/build-preview-annotation-css.mjs
      if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
      vp pack
      if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    } finally {
      Pop-Location
    }
  }

  $hasServerAsar = $false
  $hasAppAsar = $false

  if ($scopes.web -or $scopes.server) {
    $installedServerAsar = Join-Path $resourcesDir "server.asar"
    $serverBase = Ensure-ExtractedBase -Kind "server" -InstalledAsarPath $installedServerAsar -State $state

    if ($scopes.server) {
      Write-Host "[stage] Updating apps/server/dist in server.asar base..."
      Copy-DirectoryClean -SourceDir (Join-Path $repoRoot "apps\server\dist") -DestDir (Join-Path $serverBase "apps\server\dist")
    }
    if ($scopes.web) {
      Write-Host "[stage] Updating apps/server/dist/client with production web icons..."
      $clientDest = Join-Path $serverBase "apps\server\dist\client"
      Copy-DirectoryClean -SourceDir (Join-Path $repoRoot "apps\web\dist") -DestDir $clientDest
      Apply-ProductionWebIcons -ClientDir $clientDest
    }

    $stagedServerAsar = Join-Path $stagedDir "server.asar.new"
    Invoke-AsarHelper -Action "pack" -Source $serverBase -Target $stagedServerAsar
    Invoke-AsarHelper -Action "verify" -Source $stagedServerAsar -RequiredEntries @(
      "apps/server/dist/bin.mjs",
      "apps/server/dist/client/index.html"
    )
    $hasServerAsar = $true
  }

  if ($scopes.desktop) {
    $installedAppAsar = Join-Path $resourcesDir "app.asar"
    $appBase = Ensure-ExtractedBase -Kind "app" -InstalledAsarPath $installedAppAsar -State $state

    Write-Host "[stage] Updating apps/desktop/dist-electron in app.asar base..."
    Copy-DirectoryClean -SourceDir (Join-Path $repoRoot "apps\desktop\dist-electron") -DestDir (Join-Path $appBase "apps\desktop\dist-electron")

    $stagedAppAsar = Join-Path $stagedDir "app.asar.new"
    Invoke-AsarHelper -Action "pack" -Source $appBase -Target $stagedAppAsar
    Invoke-AsarHelper -Action "verify" -Source $stagedAppAsar -RequiredEntries @(
      "apps/desktop/dist-electron/boot.cjs",
      "apps/desktop/dist-electron/main.cjs"
    )
    $hasAppAsar = $true
  }

  $headCommit = (git rev-parse --short HEAD 2>$null)
  Write-JsonFile -Path (Join-Path $stagedDir "manifest.json") -Data ([ordered]@{
    stagedAtUtc             = (Get-Date).ToUniversalTime().ToString("o")
    commit                  = "$headCommit".Trim()
    scopes                  = $scopeLabels
    hasServerAsar           = $hasServerAsar
    hasAppAsar              = $hasAppAsar
    clearServerCompileCache = [bool]$scopes.server
  })

  if ($StageOnly) {
    Write-Host ""
    Write-Host "Staged hotpatch ready at $stagedDir" -ForegroundColor Green
    Write-Host "Apply in an external PowerShell window:" -ForegroundColor Yellow
    Write-Host "  pwsh -File `"$PSCommandPath`" -ApplyOnly -ForceRestart"
    exit 0
  }

  if (Test-RunningInsideTargetApp -TargetExePath $exePath) {
    Write-Host ""
    Write-Host "Build & staging complete, but this shell is running inside 77 Code." -ForegroundColor Yellow
    Write-Host "To avoid interrupting the current session, run this command in an external PowerShell window to swap and relaunch:" -ForegroundColor Yellow
    Write-Host "  pwsh -File `"$PSCommandPath`" -ApplyOnly -ForceRestart" -ForegroundColor Green
    exit 0
  }

  Apply-StagedArtifacts
} finally {
  Pop-Location
}
