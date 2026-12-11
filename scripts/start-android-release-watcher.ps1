param(
  [switch]$InstallScheduledTask,
  [switch]$UninstallScheduledTask,
  [switch]$BuildOnStart,
  [switch]$DryRun,
  [int]$PollMs = 3000,
  [int]$DebounceMs = 2000,
  [string]$StateDir = "",
  [string]$TaskName = "T3Code-Android-Main-Release-Watcher"
)

$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$watcherScript = Join-Path $PSScriptRoot "watch-personal-android-release.ts"

if ($UninstallScheduledTask) {
  if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "Removed Scheduled Task: $TaskName"
  } else {
    Write-Host "Scheduled Task not found: $TaskName"
  }
  exit 0
}

$nodeCmd = (Get-Command node -ErrorAction Stop).Source
$nodeArgs = @(
  "`"$watcherScript`"",
  "--repo-root", "`"$repoRoot`"",
  "--poll-ms", "$PollMs",
  "--debounce-ms", "$DebounceMs"
)
if ($StateDir) { $nodeArgs += @("--state-dir", "`"$StateDir`"") }
if ($BuildOnStart) { $nodeArgs += "--build-on-start" }
if ($DryRun) { $nodeArgs += "--dry-run" }

if ($InstallScheduledTask) {
  $action = New-ScheduledTaskAction -Execute $nodeCmd -Argument ($nodeArgs -join " ") -WorkingDirectory $repoRoot
  $trigger = New-ScheduledTaskTrigger -AtLogOn
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
  Write-Host "Registered Scheduled Task '$TaskName' (AtLogOn). Start now with: Start-ScheduledTask -TaskName '$TaskName'"
  exit 0
}

$drainLoopScript = Join-Path $PSScriptRoot "drain-android-release-loop.ps1"
$drainCommand = Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" |
  Where-Object { $_.CommandLine -like "*drain-android-release-loop.ps1*" }
if (-not $drainCommand -and (Test-Path -LiteralPath $drainLoopScript)) {
  $drainStart = New-Object System.Diagnostics.ProcessStartInfo
  $drainStart.FileName = "powershell.exe"
  $drainStart.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$drainLoopScript`""
  $drainStart.UseShellExecute = $false
  $drainStart.CreateNoWindow = $true
  [void][System.Diagnostics.Process]::Start($drainStart)
}

$logDir = Join-Path $env:USERPROFILE ".t3\android-release"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$watcherLog = Join-Path $logDir "watcher.log"
$watcherErr = Join-Path $logDir "watcher.err.log"
Write-Host "Starting Android main release watcher for $repoRoot (poll=${PollMs}ms, debounce=${DebounceMs}ms)..."
# The watcher appends watcher.log itself. Discard stdout so a hidden console cannot
# block, and so this process exiting does not close the log pipe under node.
& $nodeCmd $watcherScript --repo-root $repoRoot --poll-ms $PollMs --debounce-ms $DebounceMs @(if ($StateDir) { "--state-dir", $StateDir }) @(if ($BuildOnStart) { "--build-on-start" }) @(if ($DryRun) { "--dry-run" }) 1> $null 2>> $watcherErr
exit $LASTEXITCODE
