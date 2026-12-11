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
  # ShellExecute does not inherit handles. The drain also restarts itself this way
  # when launched without -Detached.
  Start-Process -FilePath "powershell.exe" -WindowStyle Hidden -ArgumentList @(
    "-NoProfile",
    "-WindowStyle", "Hidden",
    "-ExecutionPolicy", "Bypass",
    "-File", $drainLoopScript,
    "-Detached"
  ) | Out-Null
}

Write-Host "Starting Android main release watcher for $repoRoot (poll=${PollMs}ms, debounce=${DebounceMs}ms)..."
# The watcher appends watcher.log and watcher.err.log itself. Discard both streams
# so a hidden console cannot block and this process never holds those files open.
& $nodeCmd $watcherScript --repo-root $repoRoot --poll-ms $PollMs --debounce-ms $DebounceMs @(if ($StateDir) { "--state-dir", $StateDir }) @(if ($BuildOnStart) { "--build-on-start" }) @(if ($DryRun) { "--dry-run" }) 1> $null 2> $null
exit $LASTEXITCODE
