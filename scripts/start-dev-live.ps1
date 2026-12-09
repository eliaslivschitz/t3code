param(
  [int]$DelaySeconds = 0,
  [switch]$NoPauseOnExit,
  [string]$RepoRoot = (Split-Path -Parent $PSScriptRoot)
)

$ErrorActionPreference = "Continue"
$Host.UI.RawUI.WindowTitle = "T3 Code (Dev) - $RepoRoot [shared ~/.t3/userdata]"

$logFile = Join-Path $env:TEMP "t3-dev-live.log"

Write-Host "============================================================" -ForegroundColor Cyan
Write-Host " T3 Code (Dev) Launcher - Shared Home" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "Repo:      $repoRoot"
Write-Host "State dir: $env:USERPROFILE\.t3\userdata (T3CODE_DEV_SHARED_HOME=1)"
Write-Host "Log file:  $logFile"
Write-Host ""

if ($DelaySeconds -gt 0) {
  Write-Host "Waiting $DelaySeconds seconds before stopping stock T3 Code (Beta)..." -ForegroundColor Yellow
  Start-Sleep -Seconds $DelaySeconds
}

# 1. Gracefully stop stock T3 Code (Beta) so it releases ~/.t3/userdata cleanly.
$stockProcs = Get-Process -Name "T3 Code (Beta)" -ErrorAction SilentlyContinue
if ($stockProcs) {
  Write-Host "Stopping stock T3 Code (Beta) ($($stockProcs.Count) processes)..." -ForegroundColor Yellow
  foreach ($p in $stockProcs) {
    if ($p.MainWindowHandle -ne 0) {
      try { [void]$p.CloseMainWindow() } catch {}
    }
  }
  $deadline = (Get-Date).AddSeconds(8)
  while ((Get-Date) -lt $deadline) {
    $remaining = Get-Process -Name "T3 Code (Beta)" -ErrorAction SilentlyContinue
    if (-not $remaining) { break }
    Start-Sleep -Milliseconds 500
  }
  $remaining = Get-Process -Name "T3 Code (Beta)" -ErrorAction SilentlyContinue
  if ($remaining) {
    Write-Host "Force-stopping remaining stock T3 Code (Beta) processes ($($remaining.Count))..." -ForegroundColor Yellow
    $remaining | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 2
  }
  Write-Host "Stock T3 Code (Beta) stopped." -ForegroundColor Green
}

# Clean up any leftover stock resource-monitor from AppData\Local\Programs\t3code
$stockMonitor = Get-CimInstance Win32_Process -Filter "Name = 't3-resource-monitor.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.ExecutablePath -like "*AppData\Local\Programs\t3code*" }
foreach ($m in $stockMonitor) {
  try { Stop-Process -Id $m.ProcessId -Force -ErrorAction SilentlyContinue } catch {}
}

# 2. Sanitize environment inherited from any T3 agent shell.
$varsToClear = @(
  "ELECTRON_RUN_AS_NODE",
  "T3CODE_HOME",
  "T3CODE_PORT",
  "T3CODE_HOST",
  "T3CODE_MODE",
  "T3CODE_NO_BROWSER",
  "T3CODE_DESKTOP_WS_URL",
  "T3CODE_LAN",
  "T3CODE_SINGLE_ORIGIN_DEV",
  "T3CODE_DEV_AUTH_TOKEN",
  "T3_SERVICE_LAUNCHER_CONTEXT",
  "T3_BOOT_SERVICE_UNIT",
  "VITE_DEV_SERVER_URL",
  "VITE_HTTP_URL",
  "VITE_WS_URL",
  "PORT",
  "HOST"
)
foreach ($v in $varsToClear) {
  Remove-Item "Env:$v" -ErrorAction SilentlyContinue
}

# 3. Launch Dev Desktop against shared ~/.t3/userdata
$env:T3CODE_DEV_SHARED_HOME = "1"
Set-Location $repoRoot

Write-Host ""
Write-Host "Starting T3 Code (Dev) from $repoRoot..." -ForegroundColor Green
Write-Host "(Keep this window open while running T3 Code Dev. Ctrl+C stops it cleanly.)" -ForegroundColor DarkGray
Write-Host ""

$exitCode = 0
try {
  corepack pnpm dev:desktop 2>&1 | Tee-Object -FilePath $logFile
  $exitCode = $LASTEXITCODE
} catch {
  Write-Host "Error launching T3 Code (Dev): $_" -ForegroundColor Red
  $exitCode = 1
}

if (-not $NoPauseOnExit -and $exitCode -ne 0) {
  Write-Host ""
  Write-Host "T3 Code (Dev) exited with code $exitCode. Press Enter to close." -ForegroundColor Red
  Read-Host
}
exit $exitCode
