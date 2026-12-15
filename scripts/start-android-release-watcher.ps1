param(
  [switch]$InstallScheduledTask,
  [switch]$UninstallScheduledTask,
  [switch]$BuildOnStart,
  [switch]$DryRun,
  [int]$PollMs = 3000,
  [int]$DebounceMs = 2000,
  [string]$StateDir = "",
  [string]$TaskName = "T3Code-Android-Main-Release-Watcher",
  [string]$ProbeLogDir = ""
)

$ErrorActionPreference = "Stop"

$script:CaptureQueues = @{}

function Start-CapturedProcess([string]$FileName, [string]$Arguments, [string]$WorkingDirectory, [string]$ErrLog) {
  $startInfo = New-Object System.Diagnostics.ProcessStartInfo
  $startInfo.FileName = $FileName
  $startInfo.Arguments = $Arguments
  $startInfo.WorkingDirectory = $WorkingDirectory
  $startInfo.UseShellExecute = $false
  $startInfo.RedirectStandardOutput = $true
  $startInfo.RedirectStandardError = $true
  $startInfo.CreateNoWindow = $true
  $started = [System.Diagnostics.Process]::Start($startInfo)
  # -MessageData, not $using:. Windows PowerShell 5.1 throws on $using inside
  # Register-ObjectEvent, and an empty catch then leaves the log empty.
  # The actions only enqueue. A lock around AppendAllText dropped lines, and
  # writing the queue here keeps stdout and stderr in arrival order.
  $queue = New-Object 'System.Collections.Concurrent.ConcurrentQueue[string]'
  $script:CaptureQueues[$started.Id] = @{ Queue = $queue; Log = $ErrLog }
  Register-ObjectEvent -InputObject $started -EventName ErrorDataReceived -MessageData $queue -Action {
    $line = $EventArgs.Data
    if (-not $line) { return }
    ([System.Collections.Concurrent.ConcurrentQueue[string]]$Event.MessageData).Enqueue([string]$line)
  } | Out-Null
  Register-ObjectEvent -InputObject $started -EventName OutputDataReceived -MessageData $queue -Action {
    $line = $EventArgs.Data
    if (-not $line) { return }
    ([System.Collections.Concurrent.ConcurrentQueue[string]]$Event.MessageData).Enqueue([string]$line)
  } | Out-Null
  $started.BeginErrorReadLine()
  $started.BeginOutputReadLine()
  return $started
}

function Receive-CapturedLines([System.Diagnostics.Process]$Proc) {
  $held = $script:CaptureQueues[$Proc.Id]
  if (-not $held) { return $false }
  $utf8 = New-Object System.Text.UTF8Encoding $false
  $line = ""
  $got = $false
  while ($held.Queue.TryDequeue([ref]$line)) {
    $got = $true
    try { [System.IO.File]::AppendAllText([string]$held.Log, "$line`n", $utf8) } catch {}
  }
  return $got
}

function Flush-CapturedLines([System.Diagnostics.Process]$Proc) {
  do {
    Start-Sleep -Milliseconds 50
    $more = Receive-CapturedLines $Proc
  } while ($more)
  Start-Sleep -Milliseconds 50
  Receive-CapturedLines $Proc | Out-Null
}

if ($ProbeLogDir) {
  New-Item -ItemType Directory -Force -Path $ProbeLogDir | Out-Null
  $probeLog = Join-Path $ProbeLogDir "watcher.err.log"
  $probeNode = (Get-Command node -ErrorAction Stop).Source
  $probe = Start-CapturedProcess $probeNode "-e `"for (let i = 0; i < 5; i++) { console.error('err-' + i); console.log('out-' + i); }`"" (Get-Location).Path $probeLog
  while (-not $probe.HasExited) {
    Receive-CapturedLines $probe | Out-Null
    Start-Sleep -Milliseconds 200
  }
  $probe.WaitForExit() | Out-Null
  Flush-CapturedLines $probe
  exit $probe.ExitCode
}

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

if ($InstallScheduledTask) {
  # Launch this script, not node. A direct node action skips stderr capture.
  # Wrap in headless conhost so Task Scheduler starts without flashing a console window.
  $launcherArgs = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$PSCommandPath`""
  if ($StateDir) { $launcherArgs += " -StateDir `"$StateDir`"" }
  if ($BuildOnStart) { $launcherArgs += " -BuildOnStart" }
  if ($DryRun) { $launcherArgs += " -DryRun" }
  if ($PollMs -ne 3000) { $launcherArgs += " -PollMs $PollMs" }
  if ($DebounceMs -ne 2000) { $launcherArgs += " -DebounceMs $DebounceMs" }
  $conhost = Join-Path $env:SystemRoot "System32\conhost.exe"
  $powershellExe = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
  $action = New-ScheduledTaskAction -Execute $conhost -Argument "--headless `"$powershellExe`" $launcherArgs" -WorkingDirectory $repoRoot
  $taskUser = if ($env:USERDOMAIN) { "$env:USERDOMAIN\$env:USERNAME" } else { $env:USERNAME }
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $taskUser
  $principal = New-ScheduledTaskPrincipal -UserId $taskUser -LogonType Interactive -RunLevel Limited
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
  $settings.Priority = 5
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force -ErrorAction Stop | Out-Null
  Write-Host "Registered Scheduled Task '$TaskName' (AtLogOn for $taskUser). Start now with: Start-ScheduledTask -TaskName '$TaskName'"
  exit 0
}

$drainLoopScript = Join-Path $PSScriptRoot "drain-android-release-loop.ps1"
$drainCommand = $null
try {
  $drainCommand = Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object {
    ($_.Name -eq "powershell.exe" -or $_.Name -eq "pwsh.exe") -and $_.CommandLine -like "*drain-android-release-loop.ps1*"
  }
} catch {
  $drainCommand = $null
}
if (-not $env:T3_ANDROID_RELEASE_OBSERVATIONS -and -not $drainCommand -and (Test-Path -LiteralPath $drainLoopScript)) {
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
try {
  $proc = Start-CapturedProcess $nodeCmd $argList $repoRoot $errLog
} catch {
  Add-WatcherErr "$($_.Exception.Message)`n"
  exit 1
}
# Start-Sleep pumps the error-line events. A blocking WaitForExit does not, so a
# full stderr buffer would stall node until the launcher itself was stuck.
while (-not $proc.HasExited) {
  Receive-CapturedLines $proc | Out-Null
  Start-Sleep -Milliseconds 500
}
$proc.WaitForExit() | Out-Null
Flush-CapturedLines $proc
exit $proc.ExitCode
