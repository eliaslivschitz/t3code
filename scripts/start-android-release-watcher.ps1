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
$drainCommand = Get-CimInstance Win32_Process | Where-Object {
  ($_.Name -eq "powershell.exe" -or $_.Name -eq "pwsh.exe") -and $_.CommandLine -like "*drain-android-release-loop.ps1*"
}
if (-not $drainCommand -and (Test-Path -LiteralPath $drainLoopScript)) {
  # ShellExecute does not inherit handles. One argument string, because
  # Windows PowerShell 5.1 joins an -ArgumentList array with spaces and
  # drops the quotes a path under "AI Development" needs.
  $drainArgs = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$drainLoopScript`" -Detached"
  Start-Process -FilePath "powershell.exe" -WindowStyle Hidden -ArgumentList $drainArgs | Out-Null
}

Write-Host "Starting Android main release watcher for $repoRoot (poll=${PollMs}ms, debounce=${DebounceMs}ms)..."
$logDir = if ($StateDir) { $StateDir } else { Join-Path $env:USERPROFILE ".t3\android-release" }
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$errLog = Join-Path $logDir "watcher.err.log"
$utf8 = New-Object System.Text.UTF8Encoding $false

function Move-LegacyUtf16Log([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { return }
  $stream = $null
  try {
    $stream = [System.IO.File]::Open($Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
    $bytes = New-Object byte[] 2
    $read = $stream.Read($bytes, 0, 2)
    if ($read -lt 2) { return }
    $utf16 = ($bytes[0] -eq 0xFF -and $bytes[1] -eq 0xFE) -or ($bytes[0] -eq 0xFE -and $bytes[1] -eq 0xFF)
    if (-not $utf16) { return }
  } catch {
    return
  } finally {
    if ($stream) { $stream.Dispose() }
  }
  $dest = "$Path.utf16.$PID.$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())"
  try { [System.IO.File]::Move($Path, $dest) } catch {}
}

Move-LegacyUtf16Log (Join-Path $logDir "watcher.log")
Move-LegacyUtf16Log $errLog

function Add-WatcherErr([string]$Text) {
  if ([string]::IsNullOrEmpty($Text)) { return }
  try { [System.IO.File]::AppendAllText($errLog, $Text, $utf8) } catch {}
}

# ProcessStartInfo, not `&` with 2>>. Windows PowerShell 5.1 turns the first
# stderr line of a native command into a terminating NativeCommandError under
# $ErrorActionPreference = Stop, and that exits before node can log it.
$argList = "`"$watcherScript`" --repo-root `"$repoRoot`" --poll-ms $PollMs --debounce-ms $DebounceMs"
if ($StateDir) { $argList += " --state-dir `"$StateDir`"" }
if ($BuildOnStart) { $argList += " --build-on-start" }
if ($DryRun) { $argList += " --dry-run" }
$startInfo = New-Object System.Diagnostics.ProcessStartInfo
$startInfo.FileName = $nodeCmd
$startInfo.Arguments = $argList
$startInfo.WorkingDirectory = $repoRoot
$startInfo.UseShellExecute = $false
$startInfo.RedirectStandardOutput = $true
$startInfo.RedirectStandardError = $true
$startInfo.CreateNoWindow = $true
try {
  $proc = [System.Diagnostics.Process]::Start($startInfo)
} catch {
  Add-WatcherErr "$($_.Exception.Message)`n"
  exit 1
}
$errLogPath = $errLog
Register-ObjectEvent -InputObject $proc -EventName ErrorDataReceived -Action {
  $line = $EventArgs.Data
  if ($line) {
    $enc = New-Object System.Text.UTF8Encoding $false
    try { [System.IO.File]::AppendAllText($using:errLogPath, "$line`n", $enc) } catch {}
  }
} | Out-Null
Register-ObjectEvent -InputObject $proc -EventName OutputDataReceived -Action { } | Out-Null
$proc.BeginErrorReadLine()
$proc.BeginOutputReadLine()
# Start-Sleep pumps the error-line events. A blocking WaitForExit does not, so a
# full stderr buffer would stall node until the launcher itself was stuck.
while (-not $proc.HasExited) {
  Start-Sleep -Milliseconds 500
}
Start-Sleep -Milliseconds 500
exit $proc.ExitCode
